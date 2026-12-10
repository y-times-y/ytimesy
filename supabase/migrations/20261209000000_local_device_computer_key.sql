-- A computer's random install key (docs/design/local-only-chats.md; the
-- duplicate-computer fix). The desktop app keeps one random id of its own
-- install and sends it when it pairs. A computer that pairs again after losing
-- its identity (changed signing keys, a reset) then comes back as the SAME
-- computer instead of a second row with a second computer Super agent.
-- Additive only; inert until an app that sends the key pairs. A database
-- without this file still pairs as before (the service falls back).
-- NOT applied by the agent that wrote it; the owner runs it.
set local lock_timeout = '5s';

alter table public.local_device
  add column if not exists computer_key text
    check (computer_key is null or computer_key ~ '^[0-9a-f-]{36}$');

-- One ACTIVE computer per account and key. A removed computer frees its key.
create unique index if not exists local_device_active_computer_key
  on public.local_device (user_id, computer_key)
  where revoked_at is null and computer_key is not null;

-- Rollback: drop index if exists public.local_device_active_computer_key;
--           alter table public.local_device drop column if exists computer_key;
