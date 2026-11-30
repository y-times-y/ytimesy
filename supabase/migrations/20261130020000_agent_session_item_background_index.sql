-- backgroundCommandItemsForOwner (the sidebar and the chat page) reads every
-- background command item of a chat, exited or not. The existing partial index
-- (agent_session_item_open_background) holds only the open ones, so the query
-- walked all of a chat's items by primary key and read each item's jsonb: for
-- the 7,000-item Super agent chat that is the whole transcript on every page
-- load, and it was in 17 of 12 sampled snapshots of pg_stat_activity on
-- 2026-11-30 (the database's CPU at 95%). This partial index holds only the
-- items that carry a background record, in the query's own order.
--
-- If it was already built by hand with CREATE INDEX CONCURRENTLY (the way to
-- build it on a busy database without blocking writes), this is a no-op.
set local lock_timeout = '5s';

create index if not exists agent_session_item_background
 on public.agent_session_item(session_id, position)
 where kind = 'dynamicToolCall'
  and item->'background' is not null;
