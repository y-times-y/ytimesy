-- The model catalog of a user's Codex subscription as last read, shared by
-- every Worker instance and turn box (src/server/adapters/codex-catalog-cache.ts).
-- Each instance used to ask the provider itself, and a burst of turns got
-- HTTP 429. The catalog changes rarely: a copy under 15 minutes old is used
-- as is, an older one (up to 6 hours) is served while a refresh runs, and it
-- stands in when the provider rejects the read. Additive and idempotent; the
-- code works without the table (the read answers nothing).
set local lock_timeout = '5s';

create table if not exists public.codex_catalog_cache (
  user_id text primary key,
  catalog jsonb not null,
  fetched_at timestamptz not null default now()
);
alter table public.codex_catalog_cache enable row level security;
revoke all on public.codex_catalog_cache from anon, authenticated;
