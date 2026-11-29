-- Workspace hosts (infra/workspace-host, docs/infrastructure-as-code.md
-- "Workspace host fleet"): EC2 instances that enroll with the edge and each
-- hold one of the fixed tunnel slots (host-<n>.ws.<domain>). A row is live
-- while neither released (its slot went to another host after 2 minutes of
-- silence) nor revoked; a slot and an instance each have at most one live
-- row. Additive and idempotent.
set local lock_timeout = '5s';

create table if not exists public.workspace_host (
  id uuid primary key default gen_random_uuid(),
  slot integer not null check (slot between 1 and 64),
  instance_id text not null,
  hostname text not null,
  enrolled_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  capacity integer check (capacity >= 0),
  free_slots integer check (free_slots >= 0),
  version text,
  released_at timestamptz,
  revoked_at timestamptz
);
alter table public.workspace_host enable row level security;
revoke all on public.workspace_host from anon, authenticated;

create unique index if not exists workspace_host_live_slot
  on public.workspace_host (slot)
  where released_at is null and revoked_at is null;
create unique index if not exists workspace_host_live_instance
  on public.workspace_host (instance_id)
  where released_at is null and revoked_at is null;
create index if not exists workspace_host_instance
  on public.workspace_host (instance_id);

-- Enrollment signatures already used (an STS signature stays valid about
-- 15 minutes), kept until they would have expired.
create table if not exists public.workspace_host_enrollment (
  digest text primary key,
  expires_at timestamptz not null
);
alter table public.workspace_host_enrollment enable row level security;
revoke all on public.workspace_host_enrollment from anon, authenticated;
