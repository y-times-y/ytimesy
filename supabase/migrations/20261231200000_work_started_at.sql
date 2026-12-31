-- A lock the migration cannot get within 5 s fails (and rolls back) instead of queueing behind a long transaction and blocking writers.
set local lock_timeout = '5s';
set local statement_timeout = '30s';

-- When the thread's present stretch of work began, for "Working · 1h 5m".
-- Additive: null (every row now) shows the present turn's own start, as before.
alter table public.agent_session add column if not exists work_started_at timestamptz;

-- THE RULE for a stretch of work, and its only writer. It fills the column in
-- the write that changes turn_status or waiting_on, by any code (old code too),
-- so it adds no write of its own. The Mac's own store follows the same rule
-- (src/domain/work-stretch.ts).
--
-- A stretch begins when an idle thread starts a turn. Between turns it goes on
-- only for work the thread still has open, however long the gap:
--   * a helper at any depth still runs (never a side chat);
--   * a helper's report has not been delivered;
--   * a message waits in the thread's queue;
--   * a background command runs. The next turn joins the stretch only when a
--     command ended just before it: a dev server left running must not join
--     tomorrow's question to today's work.
-- It ends when a turn ends with none of these, fails, or leaves the thread
-- waiting for the person, and when it is stopped, unless a message waits (Send
-- now stops the turn to send it). A timer or an event the thread set for
-- itself is not open work: the thread rests until then.
--
-- Every turn writes this table, so the time may never cost a turn: any error in
-- here is caught and leaves null (the present turn's own start is shown), each
-- lookup reads through an index and stops at a bound, and it takes no row lock.
-- To take it out while the code that reads the column is live:
-- supabase/rollbacks/20261231200000_work_started_at.sql.
create or replace function public.agent_session_work_started_at() returns trigger
 language plpgsql set search_path = public, pg_temp as $$
declare
 starts boolean := coalesce(new.turn_status = 'running', false);
begin
 if tg_op = 'INSERT' then
  if starts then new.work_started_at := now(); end if;
  return new;
 end if;
 -- Set by agent_session_waiting_on_after once the ended turn's items are in.
 if new.waiting_on is not null and not starts then
  new.work_started_at := null;
  return new;
 end if;
 if new.turn_status is not distinct from old.turn_status then return new; end if;
 if old.work_started_at is null then
  if starts then new.work_started_at := now(); end if;
  return new;
 end if;
 if new.turn_status = 'failed' then
  new.work_started_at := null;
  return new;
 end if;

 if exists (select 1 from agent_peer_inbox q where q.recipient_id = new.id and not q.accepted) then
  return new;
 end if;
 -- 'idle' is a stopped turn; 'completed' and a start look for open work.
 if new.turn_status <> 'idle' then
  -- Helpers never nest this deep, nor are there this many.
  if exists (
   with recursive helpers as (
    select h.id, h.turn_status, 1 as depth from agent_session h
     where h.parent_session_id = new.id and not coalesce(h.agent_budget->'sideChat' = 'true'::jsonb, false)
    union all
    select h.id, h.turn_status, p.depth + 1 from helpers p join agent_session h on h.parent_session_id = p.id
     where p.depth < 5 and not coalesce(h.agent_budget->'sideChat' = 'true'::jsonb, false)
   )
   -- A value, not an exists: Postgres may answer that one by reading every report there is.
   select 1 from (select id, turn_status from helpers limit 300) h where h.turn_status = 'running'
    or (select true from agent_task_event e where e.child_session_id = h.id
     and e.parent_session_id = new.id and e.status <> 'delivered' limit 1)
  ) then return new; end if;
  if starts then
   -- The watcher looks once a minute, and a sleeping machine takes a while to answer.
   if exists (
    select 1 from (
     select i.item #>> '{background,endedAt}' as ended_at from agent_session_item i
     where i.session_id = new.id and i.kind = 'dynamicToolCall' and i.item->'background' is not null
     order by i.position desc limit 100
    ) c where c.ended_at::double precision > extract(epoch from now() - interval '5 minutes') * 1000
   ) then return new; end if;
  elsif exists (
   select 1 from agent_session_item i
   where i.session_id = new.id and i.kind = 'dynamicToolCall' and i.item->'background' is not null
    and (i.item #> '{background,exitCode}') is null
  ) then return new; end if;
 end if;
 new.work_started_at := case when starts then now() end;
 return new;
exception when others then
 -- The code only: a message could quote the thread's content.
 raise warning 'agent_session_work_started_at: %', sqlstate;
 new.work_started_at := null;
 return new;
end $$;
revoke all on function public.agent_session_work_started_at() from public, anon, authenticated;

drop trigger if exists agent_session_work_started_at on public.agent_session;
create trigger agent_session_work_started_at
 before insert or update of turn_status, waiting_on on public.agent_session
 for each row when (new.parent_session_id is null)
 execute function public.agent_session_work_started_at();
