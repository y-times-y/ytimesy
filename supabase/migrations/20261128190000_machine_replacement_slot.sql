-- Replacement machines (a chat whose VM the provider will not start) are made
-- at most this many at a time across every isolate, so a provider-wide
-- overload is not met with a burst of creates. A slot expires on its own
-- (a killed isolate never frees it).
create table if not exists public.machine_replacement_slot (
  slot int primary key check (slot >= 1),
  holder text not null,
  expires_at timestamptz not null
);
