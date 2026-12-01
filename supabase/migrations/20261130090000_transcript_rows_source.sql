-- The item rows are the transcript's source of truth for appends.
--
-- agent_session.items stays the chat's BASE: the items up to the last time a
-- writer rewrote the whole array (jsonb, TOASTed, 13 MB on the Super agent
-- chat). Items after it live only as rows of agent_session_item. The chat is
--
--   items[0 .. b) || (rows at positions >= b, in order)
--
-- where b is items_base, or the array's length while items_base is null
-- (agent_session_effective_items). A send's message, a turn's progress, its
-- checkpoints and its finalize write rows only, so their cost depends on what
-- they write, not on how long the chat is: no whole-array rewrite per turn
-- (one per send and one per finalize was 28 MB of WAL on a 100,000-item chat).
--
-- Writers that rewrite the whole array (restore, the stale-turn sweeps, a
-- replaced card, an edit) build the new array from the effective chat; the
-- before-trigger then resets items_base to null and the mirror trigger makes
-- the rows equal to the array, removing any row past its end. If such a
-- rewrite lands while a turn runs (a card closing mid-turn) the array holds the
-- turn's items as they were; the turn's next write lowers items_base to the
-- turn's first position, so the array's copy of them is ignored and the rows
-- (fresh) are read instead.
--
-- items_len is the array's length, kept by the trigger, so a write of rows
-- never has to read the array (a 13 MB detoast) to know it; null until a chat's
-- first row write, which fills it.
--
-- ADDITIVE: two nullable columns (no default, no table rewrite); two functions
-- are replaced (same signature), three are new. The tail columns of
-- 20261129240000_* stay and are no longer written.
set local lock_timeout = '5s';

alter table public.agent_session
 add column items_len integer,
 add column items_base integer;

-- Whole-array writes: the base is the whole array again, and its length is known.
create or replace function public.agent_session_items_rev_bump() returns trigger
 language plpgsql as $$
begin
 new.items_rev := old.items_rev + 1;
 if new.items is distinct from old.items then
  new.items_base := null;
  new.items_len := case when jsonb_typeof(new.items) = 'array' then jsonb_array_length(new.items) else 0 end;
 end if;
 return new;
end $$;

-- The whole chat: the base array's valid prefix, then the rows after it.
create or replace function public.agent_session_effective_items(s public.agent_session)
 returns jsonb language sql stable as $$
 select coalesce((
  select p.prefix || jsonb_agg(i.item order by i.position)
  from public.agent_session_item i
  where i.session_id = s.id and i.position >= p.upto
  having count(*) > 0
 ), p.prefix)
 from (
  select case when l.n <= coalesce(s.items_base, l.n) then s.items
   else coalesce((select jsonb_agg(x.e order by x.n)
    from jsonb_array_elements(s.items) with ordinality x(e, n) where x.n <= s.items_base), '[]'::jsonb)
  end as prefix,
  least(coalesce(s.items_base, l.n), l.n) as upto
  from (select coalesce(s.items_len, jsonb_array_length(s.items)) as n) l
 ) p
$$;

-- Mirror of a rewrite of the array: the rows become the array. Only rows whose
-- item differs are written (a row written by a turn after a mid-turn rewrite is
-- compared with the new array, not with the stale old one), and none is left
-- past the array's end.
create or replace function public.agent_session_item_sync() returns trigger
 language plpgsql as $$
declare
 next jsonb;
begin
 if tg_op = 'UPDATE' and new.items is not distinct from old.items then return null; end if;
 next := case when jsonb_typeof(new.items) = 'array' then new.items else '[]'::jsonb end;
 insert into public.agent_session_item as i(session_id, position, kind, item_id, starts_turn, item, rev)
 select new.id, n.o - 1, n.it->>'kind', n.it->>'id', public.agent_session_item_starts_turn(n.it), n.it, new.items_rev
 from jsonb_array_elements(next) with ordinality n(it, o)
 on conflict (session_id, position) do update
  set kind = excluded.kind, item_id = excluded.item_id,
      starts_turn = excluded.starts_turn, item = excluded.item, rev = excluded.rev
  where i.item is distinct from excluded.item;
 delete from public.agent_session_item
  where session_id = new.id and position >= jsonb_array_length(next);
 return null;
end $$;

-- A new chat's array length is known from its first row.
create function public.agent_session_items_len_init() returns trigger
 language plpgsql as $$
begin
 new.items_len := case when jsonb_typeof(new.items) = 'array' then jsonb_array_length(new.items) else 0 end;
 return new;
end $$;

create trigger agent_session_items_len_init
 before insert on public.agent_session
 for each row execute function public.agent_session_items_len_init();

-- The row write of a turn's items, with the revision the caller stamps on the
-- chat in the same statement (the caller holds the chat's row lock, sets
-- items_rev to `revision` and lowers items_base to the returned position). The
-- turn's items replace the rows from its first item (`from_id`; the end of the
-- chat when that item is not there) on, writing only rows that changed and
-- removing rows past the new end. Returns the position of the first item.
create function public.agent_session_write_turn_rows(
 session uuid, from_id text, new_items jsonb, revision bigint
) returns integer
 language plpgsql as $$
declare
 base integer;
 total integer := jsonb_array_length(new_items);
begin
 select i.position into base from public.agent_session_item i
  where i.session_id = session and i.item_id = from_id
  order by i.position limit 1;
 if base is null then
  select coalesce(max(i.position) + 1, 0) into base
   from public.agent_session_item i where i.session_id = session;
 end if;
 insert into public.agent_session_item as i(session_id, position, kind, item_id, starts_turn, item, rev)
 select session, base + n.o - 1, n.it->>'kind', n.it->>'id',
        public.agent_session_item_starts_turn(n.it), n.it, revision
 from jsonb_array_elements(new_items) with ordinality n(it, o)
 on conflict (session_id, position) do update
  set kind = excluded.kind, item_id = excluded.item_id,
      starts_turn = excluded.starts_turn, item = excluded.item, rev = excluded.rev
  where i.item is distinct from excluded.item;
 delete from public.agent_session_item
  where session_id = session and position >= base + total;
 return base;
end $$;

-- Appends items after the chat's last item (a send's message), as rows: bumps
-- the chat's revision and updates nothing else of the chat. Returns the
-- revision (null when the chat is not there). Concurrent callers are serialized
-- by the chat row's lock.
create function public.agent_session_append_rows(session uuid, new_items jsonb)
 returns bigint
 language plpgsql as $$
declare
 revision bigint;
 base integer;
begin
 update public.agent_session
  set items_rev = items_rev + 1, updated_at = now()
  where id = session
  returning items_rev into revision;
 if revision is null then return null; end if;
 select coalesce(max(i.position) + 1, 0) into base
  from public.agent_session_item i where i.session_id = session;
 insert into public.agent_session_item as i(session_id, position, kind, item_id, starts_turn, item, rev)
 select session, base + n.o - 1, n.it->>'kind', n.it->>'id',
        public.agent_session_item_starts_turn(n.it), n.it, revision
 from jsonb_array_elements(new_items) with ordinality n(it, o)
 on conflict (session_id, position) do update
  set kind = excluded.kind, item_id = excluded.item_id,
      starts_turn = excluded.starts_turn, item = excluded.item, rev = excluded.rev;
 return revision;
end $$;

-- What the chat waits on (a question, a secret, an approval, a plan), computed
-- from the rows after the last turn start: the array is only the chat's base
-- now, and the old before-trigger read all of it (140 ms on 100,000 items) on
-- every change of turn_status. Same rules as agent_session_waiting_on
-- (20261104140100_*).
create function public.agent_session_waiting_on_rows(session uuid, turn_status text)
 returns text language plpgsql stable as $$
declare
 candidate record;
 last_start integer;
begin
 if turn_status = 'running' then return null; end if;
 select max(k.position) into last_start from public.agent_session_item k
  where k.session_id = session and k.starts_turn;
 -- Newest first; only the last turn's few rows are looked at.
 for candidate in
  select t.kind, t.item from public.agent_session_item t
  where t.session_id = session and t.position > coalesce(last_start, -1)
   and t.kind in ('userQuestion','secretRequest','planProposal','pushApproval','modelSwitch')
  order by t.position desc
 loop
  if candidate.kind = 'userQuestion' then return 'question';
  elsif candidate.kind = 'secretRequest' then return 'secret';
  elsif candidate.kind = 'planProposal' then return 'plan';
  elsif candidate.kind = 'pushApproval' then
   -- Answered once the chat shows a notice for its request.
   if not exists (
    select 1 from public.agent_session_item a
    where a.session_id = session and a.kind = 'notice'
      and a.item->'pushResult'->>'requestId' = candidate.item->>'requestId'
   ) then return 'push'; end if;
  elsif candidate.item->>'state' = 'awaitingApproval' then return 'paused';
  end if;
 end loop;
 return case when turn_status = 'failed' then 'failed' end;
end $$;

-- After the rows are in place (the item mirror's trigger fires first), so a
-- whole-array write, a send and a turn's end are all seen as rows.
drop trigger if exists agent_session_waiting_on_sync on public.agent_session;
create function public.agent_session_waiting_on_after() returns trigger
 language plpgsql as $$
declare
 waiting text := public.agent_session_waiting_on_rows(new.id, new.turn_status);
begin
 if waiting is distinct from new.waiting_on then
  update public.agent_session set waiting_on = waiting where id = new.id;
 end if;
 return null;
end $$;
create trigger agent_session_waiting_on_sync
 after insert or update of items, turn_status on public.agent_session
 for each row execute function public.agent_session_waiting_on_after();

revoke all on function public.agent_session_write_turn_rows(uuid, text, jsonb, bigint) from public, anon, authenticated;
revoke all on function public.agent_session_append_rows(uuid, jsonb) from public, anon, authenticated;
