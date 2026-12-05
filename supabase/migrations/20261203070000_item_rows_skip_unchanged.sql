-- A progress write no longer touches the item rows it did not change.
--
-- agent_session_write_turn_rows (a turn's progress, checkpoint and finalize)
-- and agent_session_item_sync (any whole-array write) upserted every item they
-- were given with `on conflict do update ... where i.item is distinct from
-- excluded.item`. Postgres locks the existing row before it tests that where,
-- so every unchanged item still cost a heap row-lock record (xmax set, page
-- dirtied, about 60 bytes of WAL) on every write. A turn of 150 items wrote
-- about 10 KB of WAL per progress write when nothing but the last word had
-- changed, and one of 600 items about 37 KB (local Postgres 15, measured);
-- the per-write cost grew with the turn's length, not with what changed.
--
-- The rows to write are now chosen first: the items whose row is missing or
-- differs (jsonb equality, the same test as before). The others are never
-- touched. The `on conflict` clause stays for a row that appears between the
-- read and the write. Both functions are replaced with the same signature and
-- the same result; the rows that end up in the table are the same.
--
-- Every statement inside a volatile plpgsql function takes its own snapshot,
-- so the comparison sees what a writer that held the chat's row lock before
-- this one has already committed, exactly like the lock-then-test it replaces.
--
-- ADDITIVE AND SAFE TO APPLY AT ANY TIME: no table or column changes, and old
-- and new code call the same functions.
set local lock_timeout = '5s';

create or replace function public.agent_session_write_turn_rows(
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
 left join public.agent_session_item e
  on e.session_id = session and e.position = base + n.o - 1
 where e.item is distinct from n.it
 on conflict (session_id, position) do update
  set kind = excluded.kind, item_id = excluded.item_id,
      starts_turn = excluded.starts_turn, item = excluded.item, rev = excluded.rev
  where i.item is distinct from excluded.item;
 delete from public.agent_session_item
  where session_id = session and position >= base + total;
 return base;
end $$;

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
 left join public.agent_session_item e
  on e.session_id = new.id and e.position = n.o - 1
 where e.item is distinct from n.it
 on conflict (session_id, position) do update
  set kind = excluded.kind, item_id = excluded.item_id,
      starts_turn = excluded.starts_turn, item = excluded.item, rev = excluded.rev
  where i.item is distinct from excluded.item;
 delete from public.agent_session_item
  where session_id = new.id and position >= jsonb_array_length(next);
 return null;
end $$;

revoke all on function public.agent_session_write_turn_rows(uuid, text, jsonb, bigint) from public, anon, authenticated;
