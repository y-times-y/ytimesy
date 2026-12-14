-- A person's customizations (user styles, and later mods) kept with the
-- account, so they follow the person from the desktop app to the web and to
-- other computers (src/domain/account-customizations.ts). One row per
-- account: the whole bundle, written by the person's own app. Server-only
-- data (no Data API access). Additive.
create table if not exists user_customizations (
  user_id text primary key references auth_user(id) on delete cascade,
  bundle jsonb not null,
  updated_at timestamptz not null default now()
);
alter table user_customizations enable row level security;
revoke all on user_customizations from anon, authenticated;
