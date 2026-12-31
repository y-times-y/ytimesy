-- Takes out the trigger of 20261231200000_work_started_at.sql, by hand, while
-- the code that reads agent_session.work_started_at is live. The column stays:
-- that code reads it, and null shows the present turn's own start. Safe to run
-- again. Not a migration: nothing applies this folder.
begin;
set local lock_timeout = '3s';
drop trigger if exists agent_session_work_started_at on public.agent_session;
drop function if exists public.agent_session_work_started_at();
commit;

-- Starts already kept would now stand still. A row a turn holds is skipped:
-- run this one again until it says UPDATE 0.
update public.agent_session set work_started_at = null
where id in (select id from public.agent_session where work_started_at is not null for update skip locked);
