-- Workflow file pushes on branches (docs/workflow-push-security.md).
-- project.allow_workflow_push: the project's own switch beside the
-- YTIMESY_ALLOW_WORKFLOW_PUSH kill switch; off keeps the ordinary token.
alter table public.project
  add column if not exists allow_workflow_push boolean not null default true;

-- One row each time ytimesy asked GitHub for `workflows: write`
-- ("requested"), and each time GitHub refused a workspace push for lacking
-- it ("refused": the next push of that branch from that chat asks for it).
-- No content: the chat, the repository, the branch and how many paths.
create table if not exists public.workflow_push_grant (
  id uuid primary key default gen_random_uuid(),
  user_id text not null,
  project_id uuid not null,
  session_id uuid,
  owner text not null,
  name text not null,
  branch text not null,
  path_count int not null check (path_count >= 0),
  outcome text not null check (outcome in ('requested', 'refused')),
  created_at timestamptz not null default now()
);
create index if not exists workflow_push_grant_refused_idx
  on public.workflow_push_grant (session_id, owner, name, branch, created_at)
  where outcome = 'refused';
create index if not exists workflow_push_grant_created_idx
  on public.workflow_push_grant (created_at);
alter table public.workflow_push_grant enable row level security;
revoke all on public.workflow_push_grant from anon, authenticated;
