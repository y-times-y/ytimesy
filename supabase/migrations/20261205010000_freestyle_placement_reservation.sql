-- Freestyle placement reservations (docs/workspace-host-autoscaling.md): the running count placement reads is
-- refreshed about once a minute, so a burst placed dozens of chats on Freestyle before it moved. Each placement
-- that stays on Freestyle bumps this counter for the observation it read; the next placement adds it to that
-- observed count. Additive and idempotent.
set local lock_timeout = '5s';

create table if not exists public.freestyle_placement_reservation (
  singleton boolean primary key default true check (singleton),
  -- The count observation the reservations were made against; a newer one restarts the counter.
  observed_at timestamptz not null,
  reserved integer not null default 0 check (reserved >= 0),
  -- A row untouched for 5 minutes is ignored (the reader restarts it), so a lost release never sticks.
  updated_at timestamptz not null default now()
);
alter table public.freestyle_placement_reservation enable row level security;
revoke all on public.freestyle_placement_reservation from anon, authenticated;
