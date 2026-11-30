-- Appends or updates a turn's items as ROWS, at a cost that depends only on
-- the items it writes, never on how long the chat already is.
--
-- agent_session_append_items(session, from_position, items): the items are
-- the chat's items from `from_position` on (a running turn's own items; for a
-- stream, the latest tail). Only rows whose content changed are written, rows
-- past the new end are removed, and the session row gets one small update
-- (revision and time; `items` is not touched). Idempotent: the same call
-- twice writes nothing the second time; concurrent writers of one chat are
-- serialized by the session row's lock, and a call that raced a newer one is
-- repeated safely because it replaces the same positions with the same
-- content.
--
-- ADDITIVE: a new function, no table change. Used by the stage-1 writers
-- behind a flag (docs/transcript-storage.md); readers move to rows through
-- the shared helper first.
create function public.agent_session_append_items(
 session uuid, from_position integer, new_items jsonb
) returns bigint
 language plpgsql as $$
declare
 total integer := jsonb_array_length(new_items);
 revision bigint;
begin
 -- The chat's turn: one writer at a time, in the order the statements arrive.
 update public.agent_session
  set items_rev = items_rev + 1, updated_at = now()
  where id = session
  returning items_rev into revision;
 if revision is null then return null; end if;
 insert into public.agent_session_item as i(session_id, position, kind, item_id, starts_turn, item, rev)
 select session, from_position + n.o - 1, n.it->>'kind', n.it->>'id',
        public.agent_session_item_starts_turn(n.it), n.it, revision
 from jsonb_array_elements(new_items) with ordinality n(it, o)
 on conflict (session_id, position) do update
  set kind = excluded.kind, item_id = excluded.item_id,
      starts_turn = excluded.starts_turn, item = excluded.item, rev = excluded.rev
  where i.item is distinct from excluded.item;
 delete from public.agent_session_item
  where session_id = session and position >= from_position + total;
 return revision;
end $$;

revoke all on function public.agent_session_append_items(uuid, integer, jsonb) from public, anon, authenticated;
