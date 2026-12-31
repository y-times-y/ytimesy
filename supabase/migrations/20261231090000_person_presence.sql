-- Where a person last used ytimesy on a computer, and the thread in front of
-- them (src/domain/person-presence.ts): a thread's end rings there or on their
-- phone, not both. One row per person who has a phone, overwritten about once a
-- minute while they are there. Server-only data (no Data API access). Additive.
create table person_presence (
  user_id text primary key references auth_user(id) on delete cascade,
  at timestamptz not null default now(),
  chat_id text check (length(chat_id) <= 100),
  needs_you boolean not null,
  finished boolean not null
);
alter table person_presence enable row level security;
revoke all on person_presence from anon, authenticated;
