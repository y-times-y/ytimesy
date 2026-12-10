-- Validates the NOT VALID content_home checks that 20261203030000_content_home.sql
-- added to agent_session and api_turn. SHARE UPDATE EXCLUSIVE only: chats and
-- turns keep reading and writing during the scan. Safe to re-run.
set local lock_timeout = '5s';
set local statement_timeout = '15min';

alter table public.agent_session validate constraint agent_session_content_home_check;
alter table public.api_turn validate constraint api_turn_content_home_check;
