# Scale to 100 power users with no cash cost (plan, 2026-11-30)

**Goal.** 100 power users like the founder, with no out-of-pocket spend beyond
the Cloudflare Workers Paid plan ($5/month). Everything else runs on credits or
fixed-price compute. This is a plan with exit criteria, not a promise: each
workstream ends in a measurement, and the measurements decide the next step.

## Constraints (what we can spend)

| Vendor | Money available | Notes |
|---|---|---|
| Cloudflare | Workers Paid only; no overage | Included per month: 400k GB-s Durable Object duration, 1M DO requests, 10M Worker requests, 30M CPU ms. Usage-billed, so a bug or a busy day costs cash. |
| AWS | about $3,000 in credits, expiry unknown | At the 100-user design cost (about $700 to $1,000 a month) that is about 3 to 4 months. Runway depends on spot instances and on how many users are active at once. |
| Supabase | about $300 in credits | Medium (about $60/month) lasts about 5 months; Large (about $110) about 2.7. After that the database is a cash cost unless it moves to AWS. |
| Freestyle | credits to 2027-09-15 | Hobby plan, cannot upgrade: 40 running machines, 200 saved, 3,125 GB disk. |

**Consequence.** 100 power users cannot be free for long on credits alone: the
AWS credits last months at full load. The plan makes the cost per user as small
as possible and measures it, so the runway is known instead of guessed.

## Per-user budgets (what 100 users can use of the Cloudflare plan)

Per user per month: 4,000 GB-s Durable Object duration (about 17 minutes of one
object awake per day), 10,000 DO requests, 100,000 Worker requests, 300 CPU
seconds.

Measured 2026-11-26 to 11-30 (account totals; one user plus agents and tests, an
incident week, so an upper bound): about 10,000 to 29,000 GB-s a day of DO
duration (about 75 to 220 times over), 21,000 to 42,000 DO requests a day (60 to
125 times), about 82,000 ytimesy Worker requests a day (25 times), about 2,000 CPU
seconds a day (200 times). Durable Object duration by type, Nov 29 to 30: chat
objects 12,500 to 15,800, background jobs 10,400 to 10,900, Super agent crew 2,100
to 2,800, user hubs 230 to 750 GB-s a day.

These cannot be closed by tuning: the heavy work has to run somewhere that bills
a flat price, with Cloudflare reduced to routing and static files (free).

## Workstreams

Each has an exit criterion. Work in order; W0 and W1 can overlap.

**W0. Measure and protect (days).**
- A per-user usage view (DO duration and requests, Worker requests and CPU, DB
  write bytes) from the existing meter, in measure-only mode first. The meter's
  enforcement (`YTIMESY_CF_BUDGET_USERS`) must not be switched on for the owner
  until budgets are realistic: at today's usage it would hold every turn.
- Supabase compute sized on credits (Medium first); a calm-week baseline.
- Exit: a table of per-user usage per day for a normal week, for every vendor.

**W1. Cheap Cloudflare cuts (1 to 2 weeks).**
- Move background jobs out of per-job Durable Objects (about 10,000 of 28,000
  GB-s a day, 30 to 50 s of wall time each, mostly waiting) to billed-by-CPU
  Workers or a queue.
- Find why chat objects stay awake (`YTIMESY_DO_AWAKE_REASONS`, off in production)
  and remove the top reasons.
- Cut the web Worker's CPU (48 ms per request on average): session lookups,
  payload parsing, server calls per page. Batch the boxes' edge requests over one
  socket per turn (socket messages bill 1/20 of a request).
- Exit: DO duration, DO requests, Worker requests and CPU per user each reduced
  at least 5 times, measured against the W0 baseline.

**W2. Chat coordinator off Durable Objects (2 to 4 weeks).**
- Replace per-chat Durable Object coordination with a flat-priced service on
  AWS that holds live connections and turn state. Cloudflare keeps routing,
  sign-in and static assets. Design first (docs), then a staged cutover behind a
  per-chat switch, with the Durable Object path as fallback.
- Exit: Cloudflare usage per active user within the budgets above at the W0
  baseline's activity level.

**W3. Workspaces on EC2 (3 to 6 weeks, overlaps W2).**
- EC2 spot hosts as the default workspace home, Freestyle for snapshot builds and
  fallback (docs/workspace-capacity-design.md, milestone 1). Removes the 40-machine
  and disk limits.
- Exit: 100 simulated users' machine-hours served within the AWS budget.

**W4. Database (parallel).**
- Finish transcript storage: model-history saves (`api_turn.messages`), full
  history loads, box whole-list uploads (docs/transcript-storage.md).
- Size Postgres from the load test. To stay at zero cash after the Supabase credits,
  run it on EC2 with continuous backups, tested restore, and a standby decision.
- Exit: the load test (W5) passes on the chosen size.

**W5. Prove it (before anyone depends on it).**
- A load test with 100 synthetic power users on a copy: writes, reads, concurrent
  turns, deploys during load. Report CPU, memory, IO, p95 latency, and the
  Cloudflare and AWS usage per user.
- Exit: a measured number of users per size and per dollar, and the credit runway.

## Rules while doing this

- No production change without the owner's approval; code on branches with tests.
- One production deploy at a time; migrations before the deploy that needs them.
- Each workstream reports numbers before the next starts.
- Revisit this plan when the W0 baseline exists; the numbers above are an upper
  bound from an incident week.

## Update 2026-11-30 (evening): where the turn time actually is

Settled turns in the previous two days, by where they ran (read-only `api_turn`):

| Where the turn ran | Turns | Turn-hours |
|---|---|---|
| Claude Code on a runner box (executor node) | 428 | 30.4 |
| Claude Code controlled from the chat Durable Object | 522 | 22.8 |
| API, Codex or Grok on a turn runner box | 40 | 2.2 |

About 96% of turn time is Claude Code. A chat object costs about 470 to 600 GB-s per
turn-hour (one object awake all hour), which matches the 12,500 to 15,800 GB-s a day
measured for chat objects. So:

- Deployed so far: box turns off the object (API, Codex, Grok: 2.2 of about 55 turn-hours),
  viewers read Postgres, background jobs run in Workers from a table. Expected effect:
  about 28,000 GB-s a day to about 18,000 (jobs account for about 10,000); the chat
  objects barely move because Claude Code turns still hold them.
- The next target is Claude Code turns: the tool relay (`?relay=claude` socket,
  CLAUDE_CODE_MCP_PATH), the runner feed (beat 20 s, live 1 s), parked-turn renewals,
  and the object's own loop for executor "durable-object" Claude turns. Goal: no chat
  object awake during a Claude Code turn.
- Lesson: size the target by turn-hours per kind before building, not by one chat.
