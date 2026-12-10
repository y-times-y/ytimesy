-- Validates the NOT VALID checks that 20261121200000_local_devices.sql added to
-- agent_session and api_turn. VALIDATE CONSTRAINT scans the table but holds only
-- SHARE UPDATE EXCLUSIVE, so chats and turns keep reading and writing. Safe to
-- re-run (validating a valid constraint is a no-op). If it hits the statement
-- timeout on a very large table, raise it for this session and run it again.
set local lock_timeout = '5s';
set local statement_timeout = '15min';

alter table public.agent_session validate constraint agent_session_execution_place_check;
alter table public.agent_session validate constraint agent_session_device_placement;
alter table public.api_turn validate constraint api_turn_executor_check;
