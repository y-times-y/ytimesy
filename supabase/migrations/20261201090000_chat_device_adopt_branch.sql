-- A cloud chat moved to a computer (docs/local-execution.md, "Move to this
-- computer"): the cloud branch its work is pushed on. The computer fetches it
-- and makes the chat's worktree before the chat's first turn there, then
-- clears this. Null for every other chat.
--
-- agent_session is hot: the column is added bare (metadata only) and its check
-- is added NOT VALID, so nothing scans the table under the lock. The column is
-- new and null everywhere, so the check cannot fail for an existing row.
-- 20261201090100_chat_device_adopt_branch_validate.sql marks it valid (separate
-- transaction: VALIDATE inside this one would scan under ACCESS EXCLUSIVE).
set local lock_timeout = '5s';
set local statement_timeout = '30s';

alter table public.agent_session
  add column if not exists device_adopt_branch text;
alter table public.agent_session
  drop constraint if exists agent_session_device_adopt_branch_check;
alter table public.agent_session
  add constraint agent_session_device_adopt_branch_check
    check (device_adopt_branch is null or char_length(device_adopt_branch) <= 255) not valid;
