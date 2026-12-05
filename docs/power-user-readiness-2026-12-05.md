# 100 power users: readiness, 2026-12-05

What was measured on production on 2026-12-05 (fake model, no model spend), what was fixed, and what is still open.
The fake model answers the Anthropic API with text and, when a prompt says `[work N]`, runs one shell command that
sleeps N seconds in the chat's workspace, so every chat uses a real machine. Load users are flagged test accounts
`ytimesy-load-NNN`. Harness: `scripts/load-live.ts --users --user-offset N --chats USERS --burst K`.

## Results

| Run | Shape | Completed | Failed | What limited it |
|---|---|---|---|---|
| 100 users, first message each | 1 chat each | 100/100 replied (most turns marked failed behind the reply) | most | no machine: commitTurn failed (fixed) |
| 10 users x 57 chats, before fixes | burst | 150 | 90+ | Freestyle 429 at its cap, EC2 chats refused the fake model |
| 10 users x 57, after limits | burst | 307 | 1 | none |
| 30 users x 57 (several runs) | burst | 200-460 | 25-50 percent | GitHub hourly budget of one installation (403) |
| **100 users x 4 chats, typical hour (stage I)** | 4 chats/user/min | **775** | **1** | none (storage hit 99 percent from orphan copies) |
| **100 users x 4 chats, typical hour (stage K3)** | same | **669** | **0** | none (91 orphan copies, storage 99.8 percent) |

## What changed

Limits (same for everyone): 6 new chats a minute, 40 an hour, 25 turns at once, a flat 20 machines, work waits
instead of failing for up to 15 minutes. EC2 daily budget $20. Placement reservations and overflow to EC2 at storage
70 percent or 150 machines. Eviction with headroom (start at 70 percent / 140 saved, clear 40 per pass). Burst
scale-out of EC2 hosts (never at zero demand). Stale never-saved chats (72 h) no longer hold a host up. Central NUL
guard (22P05). Git proxy: one GitHub call per check, 60 s grants shared across isolates, host repository cache,
GitHub reads cached, live `github.rest_budget` log line. Orphan Freestyle machines: leak fixes, sweep on by default
(40 per pass, 8 minutes for a copy whose chat moved), prewarm skipped when placement will overflow.

## Open

1. **Supabase pooler pool size** (owner, dashboard): the origin (4 workers x pool 4) and Hyperdrive (12) share about
   30 session-mode server connections; a burst gives `error [58000] Timed out while waiting for an open slot`. Raise the
   pool size (max_connections is 60) or move to transaction mode with a separate listen URL.
2. **GitHub budget**: all synthetic users share one installation's 5,000 calls an hour; real users each have their own.
   Bursts of more than about 400 chats an hour from synthetic users stop at 403. Wait an hour between big runs.
3. **Orphan Freestyle machines** under a burst (a prewarm copy for a chat that ends on EC2): the latest fix is deployed;
   verify with a typical-hour run once the GitHub budget has reset (look for `chat:ec2+otherVm` in the orphan trace).
4. Never run a real model through these tests: every number here is fake-model; one real-model run is still needed.
5. Owner items: rotate exposed tokens, the Claude login expires Dec 8, runner user list, spot hosts decision, monthly
   machine budget (EC2 $20 a day now), the host group is still at 8 until the 30 minute quiet timer passes.

## Test rules learned

Never delete a load user's template machine (it poisons the user). Keep the Mac awake (`caffeinate`) or the harness
times out. Clean up after every run (`fs-clear-load.mjs`, then the orphan sweep) and stop on storage 80 percent or 175
machines. The GitHub guard (`rate-guard2.py`) stops a run before the budget is gone.
