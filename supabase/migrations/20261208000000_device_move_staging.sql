-- Local-only chats, phase 5 (docs/design/local-only-chats.md, 4.6): Move to
-- cloud creates the cloud chat at the moment of the move. The computer uploads
-- the chat's history in pieces; the pieces wait here, invisible to every list
-- and read, until the commit makes them the cloud chat in ONE transaction. A
-- failed or abandoned move leaves nothing but these rows, which the abort (or
-- the one-hour sweep) deletes. Additive only. NOT applied by the agent that
-- wrote it; the owner runs it (never needed in a database that never sees a
-- local-only user).
set local lock_timeout = '5s';

create table if not exists public.device_move_staging (
  -- The move: a fresh id the computer chose, one per attempt.
  move_id uuid not null,
  user_id text not null references public.auth_user(id) on delete cascade,
  -- The chat the move will create (the same id the chat has on the computer).
  chat_id uuid not null,
  position integer not null check (position >= 0),
  item jsonb not null,
  created_at timestamptz not null default now(),
  primary key (move_id, position)
);
create index if not exists device_move_staging_user_idx
  on public.device_move_staging(user_id, created_at);
create index if not exists device_move_staging_age_idx
  on public.device_move_staging(created_at);
alter table public.device_move_staging enable row level security;
revoke all on public.device_move_staging from anon, authenticated;
