-- What a chat's agent waits for after its turn ended (src/domain/chat-wake.ts):
-- a time, a GitHub event or a call to a private address. Additive: no existing
-- table changes, except one trigger that ends an archived chat's wakes.
-- Times are epoch milliseconds in double precision, as in the crew's tables.

create table public.chat_wake (
  id uuid primary key,
  user_id text not null references public.auth_user(id) on delete cascade,
  -- The agent that wakes: the chat itself or one of its helpers.
  session_id uuid not null references public.agent_session(id) on delete cascade,
  -- The person's chat it belongs to: its limits, its page and its end are that chat's.
  root_session_id uuid not null references public.agent_session(id) on delete cascade,
  reason text not null check (length(reason) between 1 and 80),
  note text check (length(note) <= 1000),
  -- The rule as the domain reads it (StoredWakeTrigger).
  trigger jsonb not null,
  kind text not null check (kind in ('time','github','webhook')),
  repeats boolean not null,
  timezone text not null check (length(timezone) <= 64),
  status text not null default 'active'
    check (status in ('active','done','cancelled','expired','blocked')),
  problem text check (length(problem) <= 300),
  -- When the chat is next woken; null while an event has not happened.
  due_at double precision,
  expires_at double precision,
  -- github: the repository whose events count.
  repository_id bigint,
  -- webhook: sha256 of the address's token; the token itself is never stored.
  token_hash text unique check (token_hash ~ '^[a-f0-9]{64}$'),
  call_window double precision not null default 0,
  calls_in_window integer not null default 0,
  -- Fires so far; the one being delivered is fires + 1.
  fires integer not null default 0,
  -- Events that came while the wake held as many as it keeps.
  uncounted integer not null default 0,
  failures integer not null default 0,
  -- A delivery in progress: nobody else takes the wake before this.
  leased_until double precision not null default 0,
  created_at double precision not null,
  ended_at double precision,
  check (kind <> 'github' or repository_id is not null),
  check (kind <> 'webhook' or token_hash is not null)
);
create index chat_wake_session on public.chat_wake (session_id);
create index chat_wake_root on public.chat_wake (root_session_id);
create index chat_wake_user on public.chat_wake (user_id) where status = 'active';
create index chat_wake_due on public.chat_wake (due_at) where status = 'active' and due_at is not null;
create index chat_wake_expiry on public.chat_wake (expires_at) where status = 'active' and expires_at is not null;
create index chat_wake_repository on public.chat_wake (repository_id) where status = 'active' and kind = 'github';

-- What came in and was not told yet. The key makes a redelivery the same event.
create table public.chat_wake_event (
  wake_id uuid not null references public.chat_wake(id) on delete cascade,
  key text not null check (length(key) <= 80),
  at double precision not null,
  title text not null check (length(title) <= 200),
  body text not null check (length(body) <= 9000),
  -- The fire that carries it, once one was started.
  fire integer,
  primary key (wake_id, key)
);

-- One row per fire: the daily limits count them, and a delivery that is tried
-- again sends exactly the same message.
create table public.chat_wake_fire (
  wake_id uuid not null references public.chat_wake(id) on delete cascade,
  fire integer not null check (fire > 0),
  user_id text not null,
  root_session_id uuid not null,
  kind text not null check (kind in ('time','event','expired')),
  at double precision not null,
  due_at double precision not null,
  uncounted integer not null default 0,
  primary key (wake_id, fire)
);
create index chat_wake_fire_user on public.chat_wake_fire (user_id, at);

-- Archiving happens in several places; a hidden chat and its helpers must never
-- be woken. A helper that waited is at rest from then on.
create function public.end_archived_chat_wakes() returns trigger
language plpgsql set search_path = public as $$
begin
  update chat_wake set status = 'cancelled', due_at = null,
    ended_at = extract(epoch from now()) * 1000
  where root_session_id = new.id and status in ('active','blocked');
  with recursive helpers as (
    select id from agent_session where parent_session_id = new.id
    union all
    select s.id from agent_session s join helpers h on s.parent_session_id = h.id
  )
  update agent_session set task_state = 'idle'
  where id in (select id from helpers) and task_state = 'waiting';
  return new;
end;
$$;
create trigger agent_session_archived_wakes
  after update of archived_at on public.agent_session
  for each row when (old.archived_at is null and new.archived_at is not null)
  execute function public.end_archived_chat_wakes();

-- Server-only data: never through the Data API.
alter table public.chat_wake enable row level security;
alter table public.chat_wake_event enable row level security;
alter table public.chat_wake_fire enable row level security;
revoke all on public.chat_wake, public.chat_wake_event, public.chat_wake_fire
  from public, anon, authenticated;
revoke all on function public.end_archived_chat_wakes() from public, anon, authenticated;
