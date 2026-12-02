-- A cloud chat moved to a computer (docs/local-execution.md, "Move to this
-- computer"): the cloud branch its work is pushed on. The computer fetches it
-- and makes the chat's worktree before the chat's first turn there, then
-- clears this. Null for every other chat.
set local lock_timeout = '5s';

alter table public.agent_session
  add column if not exists device_adopt_branch text
    check (device_adopt_branch is null or char_length(device_adopt_branch) <= 255);
