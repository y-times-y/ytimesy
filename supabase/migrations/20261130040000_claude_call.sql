-- A Claude Code turn on a runner box calls ytimesy's MCP tools through the edge,
-- which relays each call to the box. The calls and the box's tool list were kept
-- in the chat's Durable Object (billed for wall time, awake nearly the whole
-- turn). They are rows here instead: the Worker holding the call inserts it, the
-- Worker end of the box's socket sends it and records the ack and the reply, and
-- the holding Worker reads the reply from the row.
create table if not exists public.claude_call (
  id uuid primary key,
  session_id text not null,
  turn_id text not null,
  -- The claude-call frame sent to the box (name, args, invocationId, timeouts).
  call jsonb not null,
  sent_at timestamptz,
  acked_at timestamptz,
  reply jsonb,
  replied_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists claude_call_turn
  on public.claude_call (turn_id, created_at);
create index if not exists claude_call_created
  on public.claude_call (created_at);

create table if not exists public.claude_call_tools (
  turn_id text primary key,
  session_id text not null,
  definitions jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.claude_call enable row level security;
alter table public.claude_call_tools enable row level security;
revoke all on public.claude_call from public, anon, authenticated;
revoke all on public.claude_call_tools from public, anon, authenticated;
