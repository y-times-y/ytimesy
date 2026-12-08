-- Y² per place (docs/local-execution.md, "Y² and local chats"): a project has
-- one cloud Y² and, for each of the user's computers that runs threads of the
-- project, one Y² of that computer. Before this, one Y² per project was
-- unique and could be moved between places.
--
-- A cloud Y² keeps its identity (execution_place = 'cloud'): one live per
-- project. A computer's Y² is the live Y² placed on that device: one live per
-- project and device. A Y² whose device row was removed (device_id set null)
-- is in neither index, so removing a computer never fails on a clash.
-- Idempotent; existing rows keep working (a placed Y² is now that computer's
-- Y², every other one is the cloud Y²). NOT backward compatible with the
-- previous Worker: it drops the index that main's ensureYSquaredChat names in
-- `on conflict (user_id, project_id) where chat_role='y2' and archived_at is null`,
-- so until the new code is deployed that insert fails (only when a project
-- has no Y² yet). Apply it immediately before the deploy, not days earlier.
--
-- Locks: DROP INDEX and CREATE UNIQUE INDEX on agent_session (a table of chats,
-- not messages) take ACCESS EXCLUSIVE / SHARE for the time of one scan of its
-- partial predicate, normally well under a second, in one transaction.
-- lock_timeout makes it fail cleanly (nothing changed) behind a long
-- transaction; just run it again. The statements are idempotent.
set local lock_timeout = '5s';
set local statement_timeout = '60s';

drop index if exists public.agent_session_one_y2;

create unique index if not exists agent_session_one_cloud_y2
  on public.agent_session(user_id, project_id)
  where chat_role = 'y2' and archived_at is null and execution_place = 'cloud';

create unique index if not exists agent_session_one_computer_y2
  on public.agent_session(user_id, project_id, device_id)
  where chat_role = 'y2' and archived_at is null and device_id is not null;
