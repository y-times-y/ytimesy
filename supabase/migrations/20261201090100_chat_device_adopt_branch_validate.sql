-- Marks the check added NOT VALID by 20261201090000_chat_device_adopt_branch.sql
-- as validated. Its own transaction on purpose: VALIDATE CONSTRAINT holds only
-- SHARE UPDATE EXCLUSIVE, so chats keep reading and writing during the scan.
-- Safe to re-run.
set local lock_timeout = '5s';
set local statement_timeout = '15min';

alter table public.agent_session validate constraint agent_session_device_adopt_branch_check;
