-- A small recorder so the next "why did I hit the plan limit" has data:
-- each 5-hour and weekly utilization reading of the Claude plan with its time,
-- cache-write counts, and per-thread daily token totals. Written by the same
-- bookkeeping paths as before (never failing the action); counts only.
create table if not exists claude_plan_reading (
  user_id text not null references auth_user(id) on delete cascade,
  at timestamptz not null default now(),
  status text,
  five_hour_pct smallint,
  weekly_pct smallint
);
create index if not exists claude_plan_reading_user_at on claude_plan_reading(user_id, at desc);

alter table usage_daily add column if not exists cache_write_tokens bigint not null default 0;

create table if not exists usage_session_daily (
  session_id uuid not null references agent_session(id) on delete cascade,
  day date not null,
  user_id text not null references auth_user(id) on delete cascade,
  turns integer not null default 0,
  unknown_turns integer not null default 0,
  input_tokens bigint not null default 0,
  output_tokens bigint not null default 0,
  cache_read_tokens bigint not null default 0,
  cache_write_tokens bigint not null default 0,
  primary key (session_id, day)
);
create index if not exists usage_session_daily_user_day on usage_session_daily(user_id, day desc);

alter table claude_plan_reading enable row level security;
alter table usage_session_daily enable row level security;
revoke all on claude_plan_reading, usage_session_daily from anon, authenticated;
