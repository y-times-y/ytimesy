-- New root chats per user (docs/limits.md): one row per user holds the current minute and hour windows and
-- their counts, so a chat's admission is one upsert (no advisory lock, safe through the transaction pooler).
-- Additive and idempotent.
set local lock_timeout = '5s';

create table if not exists public.chat_creation_rate (
  user_id text primary key,
  minute_start timestamptz not null,
  minute_count integer not null default 0 check (minute_count >= 0),
  hour_start timestamptz not null,
  hour_count integer not null default 0 check (hour_count >= 0)
);
alter table public.chat_creation_rate enable row level security;
revoke all on public.chat_creation_rate from anon, authenticated;
