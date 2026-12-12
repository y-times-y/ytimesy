-- The "Star on GitHub" card (src/features/workspace/star-prompt.tsx) is never
-- shown again to an account with a row here: it dismissed the card, starred
-- the repository, was sent to the repository page to star it, or had already
-- starred it. Server-only data (no Data API access). Additive.
create table if not exists star_prompt (
  user_id text primary key references auth_user(id) on delete cascade,
  decision text not null check (decision in ('dismissed','starred','opened','already-starred')),
  decided_at timestamptz not null default now()
);
alter table star_prompt enable row level security;
revoke all on star_prompt from anon, authenticated;
