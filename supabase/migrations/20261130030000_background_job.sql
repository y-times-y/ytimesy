-- On-demand background jobs (src/domain/background-job.ts) were each run by their
-- own Durable Object, billed for the wall time the job spent waiting on the
-- network. This table is their record instead: a Worker invocation claims a due
-- job with a lease and runs it (billed for CPU only), and the every-minute cron
-- claims any job whose run was cut off or is due for a retry.
create table if not exists public.background_job (
  id uuid primary key,
  kind text not null,
  payload jsonb not null,
  state text not null default 'queued' check (state in ('queued', 'running', 'done', 'failed')),
  attempts int not null default 0,
  -- Runs a Worker restart cut off; a replayable kind runs again up to MAX_JOB_INTERRUPTIONS.
  interruptions int not null default 0,
  run_at timestamptz not null default now(),
  -- A running job whose lease has lapsed was cut off; the runner renews it while it works.
  lease_until timestamptz,
  lease_token uuid,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists background_job_due
  on public.background_job (state, run_at);

alter table public.background_job enable row level security;
revoke all on public.background_job from public, anon, authenticated;
