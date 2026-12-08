-- Local chats (docs/local-execution.md): a user's own computer runs the
-- harness for chats placed on it, with the user's own model logins and a git
-- worktree per chat. The chat, its history and live updates stay here.
--
-- Lock behaviour (hot tables agent_session and api_turn): every statement that
-- needs ACCESS EXCLUSIVE is metadata only. New columns carry a constant default
-- and NO inline check (an inline check on ADD COLUMN scans the whole table under
-- the lock), the checks are added NOT VALID (enforced for new and updated rows
-- at once, no scan) and are validated by 20261121200100_local_devices_validate.sql
-- (SHARE UPDATE EXCLUSIVE: reads and writes continue). The device-queue index is
-- built CONCURRENTLY by 20261121200200_local_devices_queue_index.sql. Apply the
-- three files in order, each as its own run; a lock timeout rolls the file back
-- and re-running it is safe.
set local lock_timeout = '5s';
set local statement_timeout = '30s';

-- A user's computer, paired from the signed-in desktop app. Its identity
-- (ytdi1, turn-box-grant.ts) is signed by the edge; revoking the row stops
-- its claims at once.
create table if not exists public.local_device (
  id uuid primary key,
  user_id text not null references public.auth_user(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  platform text check (platform is null or char_length(platform) <= 32),
  version text check (version is null or char_length(version) <= 64),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz,
  running integer not null default 0 check (running between 0 and 64),
  revoked_at timestamptz
);
create index if not exists local_device_user_idx on public.local_device(user_id);
alter table public.local_device enable row level security;
revoke all on public.local_device from anon, authenticated;

-- Where a chat runs. A device chat's turns are queued for that device only.
alter table public.agent_session
  add column if not exists execution_place text not null default 'cloud',
  add column if not exists device_id uuid references public.local_device(id) on delete set null,
  add column if not exists device_folder text
    check (device_folder is null or char_length(device_folder) <= 1024);
alter table public.agent_session
  drop constraint if exists agent_session_execution_place_check;
alter table public.agent_session
  add constraint agent_session_execution_place_check
    check (execution_place in ('cloud', 'device')) not valid;
alter table public.agent_session
  drop constraint if exists agent_session_device_placement;
alter table public.agent_session
  add constraint agent_session_device_placement
    -- The device may be removed later (device_id set null); the folder stays,
    -- and the app offers to move the chat to the cloud.
    check (execution_place = 'cloud' or device_folder is not null) not valid;

-- A device turn names its device, so a claim finds it with one index.
alter table public.api_turn add column if not exists device_id uuid;
alter table public.api_turn drop constraint if exists api_turn_executor_check;
alter table public.api_turn
  add constraint api_turn_executor_check
    check (executor in ('node', 'durable-object', 'device')) not valid;
