-- The phones that get notifications (src/domain/phone-notifications.ts): one
-- row per signed-in phone app, tied to its session, so signing out, a revoked
-- session or a deleted account ends its notifications with no other step.
-- Server-only data (no Data API access). Additive.
create table phone_push_device (
  session_id text primary key references auth_session(id) on delete cascade,
  user_id text not null references auth_user(id) on delete cascade,
  token text not null unique check (length(token) between 20 and 200),
  needs_you boolean not null default true,
  finished boolean not null default true,
  updated_at timestamptz not null default now()
);
create index phone_push_device_user on phone_push_device(user_id);
alter table phone_push_device enable row level security;
revoke all on phone_push_device from anon, authenticated;
