-- "Let my other devices start chats here" (docs/local-execution.md, "Remote
-- starts"): whether the person's OTHER clients (the web app, a phone, another
-- computer) may queue turns for this paired computer. Pairing no longer
-- implies it. Off by default, and existing paired computers take that default
-- too: web-started chats on them stop until the person turns it on, in the
-- desktop app on that computer (Settings > This computer). Chats started from
-- the desktop app on the same computer are never affected.
set local lock_timeout = '5s';

alter table public.local_device
  add column if not exists remote_starts boolean not null default false;
