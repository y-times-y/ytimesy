-- Local-first chats, phase 4 (docs/design/local-first-chats.md, sections 3.5
-- and 3.6): the standing connection and the transit queue. Additive only.
-- NOT applied by the agent that wrote it; the owner runs it.
set local lock_timeout = '5s';

-- 1. What a computer publishes and the hub records.
--    public_key: the X25519 key the transit queue seals to (32 bytes, base64url).
--    remote_reads: "let my other devices read chats on this computer". On by
--      default (owner decision); turned OFF from anywhere, ON only from the app
--      on that computer (the service checks the device identity).
--    hub_connected: the hub holds this computer's socket. The hub writes it on
--      a change and refreshes last_seen_at every few minutes, so "online" is
--      hub_connected with a recent last_seen_at, or the old 60 s heartbeat.
alter table public.local_device
  add column if not exists public_key text
    check (public_key is null or public_key ~ '^[A-Za-z0-9_-]{43}$'),
  add column if not exists remote_reads boolean not null default true,
  add column if not exists hub_connected boolean not null default false;

-- 2. The transit queue: a message sent from another device to a computer's
--    chat, sealed to that computer's public key (domain/sealed-box.ts), deleted
--    when the computer acknowledges it, and expiring in minutes (a send needs an
--    online computer). Attachments are encrypted client-side and referenced by
--    object key inside the sealed payload, so the object store never holds
--    plaintext. No tombstones in v1.
create table if not exists public.local_chat_inbox (
  id uuid primary key default gen_random_uuid(),
  user_id text not null references public.auth_user(id) on delete cascade,
  device_id uuid not null references public.local_device(id) on delete cascade,
  chat_id uuid not null,
  message_id text not null check (char_length(message_id) between 1 and 128),
  sealed bytea not null check (octet_length(sealed) between 62 and 262144),
  -- The public key it was sealed to: a rotated key still opens older rows.
  recipient_key text not null check (recipient_key ~ '^[A-Za-z0-9_-]{43}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '10 minutes',
  unique (chat_id, message_id)
);
create index if not exists local_chat_inbox_device_idx
  on public.local_chat_inbox(device_id, created_at);
create index if not exists local_chat_inbox_expiry_idx
  on public.local_chat_inbox(expires_at);
alter table public.local_chat_inbox enable row level security;
revoke all on public.local_chat_inbox from anon, authenticated;
