-- Several named Super agents per project (src/domain/super-agents.ts).
--
-- A Super agent stays a chat with chat_role = 'y2'. Its rank orders a
-- project's cloud Super agents: 0 is the primary (the one every project had
-- before; every existing row is one, so existing projects are unchanged),
-- 1..n the ones the person added. Name and role are one short line each; null
-- shows the project's name and the threads' summary as before. ask_first: the
-- agent messages other agents only when the person asks it to.
--
-- super_agent_id on a thread names the Super agent that started it: that
-- agent gets the thread's wakes; null (the person started it, or the agent
-- was removed) wakes the primary.
--
-- Additive except one index: agent_session_one_cloud_y2 is rebuilt to cover
-- the primary only (rank 0), so a project may hold several cloud Super agents.
-- The previous Worker's ensureYSquaredChat names the old predicate in its
-- ON CONFLICT, so until the new code is deployed that insert fails (only for
-- a project that has no Super agent yet). Apply it immediately before the
-- deploy, as 20261202120000_y_squared_per_computer.sql was.
set local lock_timeout = '5s';
set local statement_timeout = '60s';

alter table public.agent_session
  add column if not exists super_agent_name text
    check (super_agent_name is null or char_length(super_agent_name) between 1 and 40),
  add column if not exists super_agent_role text
    check (super_agent_role is null or char_length(super_agent_role) <= 80),
  add column if not exists super_agent_rank integer not null default 0,
  add column if not exists super_agent_ask_first boolean not null default false,
  add column if not exists super_agent_id uuid;

drop index if exists public.agent_session_one_cloud_y2;
create unique index if not exists agent_session_one_cloud_y2
  on public.agent_session(user_id, project_id)
  where chat_role = 'y2' and archived_at is null and execution_place = 'cloud'
    and super_agent_rank = 0;
