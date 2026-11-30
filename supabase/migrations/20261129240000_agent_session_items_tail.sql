-- A running turn's own items live in a small column, not in the chat's whole
-- items array.
--
-- Every progress write rebuilt agent_session.items (jsonb, TOASTed, 13 MB on
-- the 6,865-item Super agent chat) from the chat's earlier items: 289 of the
-- database's 295 GB of WAL between 2026-10-27 and 2026-11-29, and the cause
-- of Supabase's Disk IO Budget warning. With a tail, a progress write
-- replaces `items_tail` (the turn's items, kilobytes) and the rows mirror
-- (agent_session_item) takes the same items at their positions; the big
-- array is rewritten once, when the turn is folded (agent_session_fold_tail).
--
-- ADDITIVE AND BACKWARD COMPATIBLE: both columns are nullable and null for
-- every chat today, which means "no tail: `items` is the whole chat", exactly
-- as before. Code that does not know them keeps working on every chat until a
-- writer starts using a tail (YTIMESY_TRANSCRIPT_TAIL, off); a chat with a
-- tail must be read through agent_session_effective_items (below), by every
-- reader of the column, before that switch is turned on
-- (docs/transcript-append-design.md lists them).
--
-- Nothing to backfill: agent_session_item already mirrors every chat's items
-- (20261026100000), so the Super agent chat and every other chat start using a
-- tail at their next turn. The rows are never rewritten in bulk.
set local lock_timeout = '5s';

alter table public.agent_session
 add column items_tail jsonb,
 -- Id of the tail's first item: the turn's user message, which is also the
 -- last item of `items` that the tail replaces.
 add column items_tail_from text;

-- The whole chat: `items` up to (not including) the tail's first item, then
-- the tail. With no tail, `items` itself.
create function public.agent_session_effective_items(s public.agent_session)
 returns jsonb language sql stable as $$
 select case when s.items_tail is null then s.items else
  coalesce((
   select jsonb_agg(x.e order by x.o)
   from jsonb_array_elements(s.items) with ordinality x(e, o)
   where x.o < coalesce(
    (select y.o from jsonb_array_elements(s.items) with ordinality y(e, o)
      where y.e->>'id' = s.items_tail_from),
    jsonb_array_length(s.items) + 1)
  ), '[]'::jsonb) || s.items_tail
 end
$$;

-- A write of the tail advances the transcript revision, like a write of items.
create trigger agent_session_items_tail_rev_bump
 before update of items_tail on public.agent_session
 for each row execute function public.agent_session_items_rev_bump();

-- Mirrors a change of the tail into the item rows: the tail's items at the
-- positions after the chat's earlier items, only where they differ, and none
-- left past its end. Same-statement, so readers of rows see the progress.
create function public.agent_session_tail_sync() returns trigger
 language plpgsql as $$
declare
 base integer;
 total integer;
begin
 if new.items_tail is null then return null; end if;
 if new.items_tail is not distinct from old.items_tail
    and new.items_tail_from is not distinct from old.items_tail_from then
  return null;
 end if;
 select i.position into base from public.agent_session_item i
  where i.session_id = new.id and i.item_id = new.items_tail_from
  order by i.position limit 1;
 if base is null then
  select coalesce(max(i.position) + 1, 0) into base
   from public.agent_session_item i where i.session_id = new.id;
 end if;
 total := jsonb_array_length(new.items_tail);
 insert into public.agent_session_item as i(session_id, position, kind, item_id, starts_turn, item, rev)
 select new.id, base + n.o - 1, n.it->>'kind', n.it->>'id',
        public.agent_session_item_starts_turn(n.it), n.it, new.items_rev
 from jsonb_array_elements(new.items_tail) with ordinality n(it, o)
 on conflict (session_id, position) do update
  set kind = excluded.kind, item_id = excluded.item_id,
      starts_turn = excluded.starts_turn, item = excluded.item, rev = excluded.rev
  where i.item is distinct from excluded.item or i.item_id is distinct from excluded.item_id;
 delete from public.agent_session_item
  where session_id = new.id and position >= base + total;
 return null;
end $$;

create trigger agent_session_tail_sync
 after update of items_tail on public.agent_session
 for each row execute function public.agent_session_tail_sync();

-- Folds a chat's tail into `items` and clears it (turn end, a failed or
-- stopped turn, a recovery or any writer that rewrites the whole array).
-- Idempotent: a chat with no tail is untouched. Returns whether it folded.
create function public.agent_session_fold_tail(session uuid) returns boolean
 language plpgsql as $$
declare
 folded integer;
begin
 update public.agent_session s
  set items = public.agent_session_effective_items(s),
      items_tail = null, items_tail_from = null, updated_at = now()
  where s.id = session and s.items_tail is not null;
 get diagnostics folded = row_count;
 return folded > 0;
end $$;

revoke all on function public.agent_session_fold_tail(uuid) from public, anon, authenticated;
