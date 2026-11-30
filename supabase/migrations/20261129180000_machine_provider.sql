-- A lock the migration cannot get within 5 s fails (and rolls back) instead of queueing behind a long transaction and blocking writers.
set local lock_timeout = '5s';
set local statement_timeout = '30s';
-- Where a chat's machine lives: Freestyle (every existing row, and the
-- default) or an EC2 workspace host (docs: workspace host v1). provider_ref
-- stays the provider's plain id; this column says which provider it names.
-- Additive and idempotent.
alter table public.agent_session add column if not exists machine_provider text not null default 'freestyle';
alter table public.workspace add column if not exists machine_provider text not null default 'freestyle';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'agent_session_machine_provider_check') then
    alter table public.agent_session add constraint agent_session_machine_provider_check
      check (machine_provider in ('freestyle','ec2'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'workspace_machine_provider_check') then
    alter table public.workspace add constraint workspace_machine_provider_check
      check (machine_provider in ('freestyle','ec2'));
  end if;
end $$;

-- The edge asks "is this VM on EC2?" per machine id; only EC2 rows are indexed.
create index if not exists agent_session_ec2_provider_ref
  on public.agent_session (provider_ref)
  where machine_provider = 'ec2' and provider_ref is not null;
