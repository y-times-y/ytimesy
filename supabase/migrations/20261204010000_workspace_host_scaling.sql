-- On-demand EC2 workspace hosts (docs/workspace-host-autoscaling.md): the origin wakes the one host when
-- Freestyle fills and sets the group to 0 when it stays quiet. Additive and idempotent; nothing reads either
-- object until YTIMESY_EC2_HOST_SCALING=on.
set local lock_timeout = '5s';

-- One row of shared state for whichever origin node holds the minute's cron tick.
create table if not exists public.workspace_host_scaling (
  singleton boolean primary key default true check (singleton),
  -- Since when the Freestyle running count has stayed below the low mark (null: not below, or unknown).
  low_since timestamptz,
  last_wake_at timestamptz,
  last_scale_down_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.workspace_host_scaling enable row level security;
revoke all on public.workspace_host_scaling from anon, authenticated;

-- When the chat's work tree was last pushed to its work-in-progress ref (written at the end of a turn on EC2 and
-- by the scale-down check). The group is set to 0 only when it is not older than the last write of any chat on the machine.
alter table public.agent_session add column if not exists ec2_wip_saved_at timestamptz;
