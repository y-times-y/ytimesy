-- migrate:no-transaction
-- The device queue index on api_turn, built CONCURRENTLY so turns keep being
-- written during the build (a plain CREATE INDEX blocks writes for the scan).
-- CONCURRENTLY cannot run in a transaction: scripts/db-migrate.ts runs a file
-- with the marker above statement by statement, outside one. A failed or
-- cancelled build leaves an INVALID index that `if not exists` would skip, so
-- the first statement drops any leftover; re-running the file is safe.
drop index concurrently if exists public.api_turn_device_queue_idx;
create index concurrently if not exists api_turn_device_queue_idx
  on public.api_turn(device_id, created_at) where state = 'queued' and executor = 'device';
