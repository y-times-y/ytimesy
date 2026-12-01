# Chat coordinator off Durable Objects (design, 2026-11-30)

W2 of docs/scale-100-power-users.md. Goal: a chat's Durable Object (`ModelConversation`,
`src/server/edge/executor.ts`) stops being billed for the hours a turn runs, so
Cloudflare usage per user fits the Workers Paid plan at 100 power users
(per user per month: 4,000 GB-s of duration, 10,000 DO requests, 100,000 Worker requests).

## What the object costs today, and why (measured and read from the code)

Chat objects used 12,500 to 15,800 GB-s a day on 2026-11-29 and 30, about 1.1 to 1.4
objects awake around the clock for one user. A Durable Object is billed from a
message until it has been idle about 10 seconds, so any traffic more often than
every 10 seconds keeps it billed. During a turn on an AWS box (executor "node")
the box pokes it constantly:

| Poke | Cadence | Where |
|---|---|---|
| Box socket `progress` | at most every 500 ms | `TURN_BOX_PROGRESS_EVERY_MS` (turn-box-protocol.ts:50); each runs `loadOwnedIdentity`, a Postgres write and the viewer relay |
| Box socket `renew` | 15 s | `TURN_BOX_RENEW_EVERY_MS` (:52); a Postgres lease renewal |
| Room lease renew over HTTP | 90 s, 180 s lease | conversation-turn-control.ts:35 |
| Viewer pushes | every snapshot or delta, while a tab watches | realtime/worker.ts pushToViewers |
| Claude Code turns | runner beat 20 s, live 1 s, quiet 30 s | claude-feed.ts |

So the object is billed for a turn's whole length, watched or not. At 1.28 GB-s
per poke, even one poke every 15 s is about 300 GB-s per turn-hour. The per-user
budget is 133 GB-s a day, under half a turn-hour.

## What the object is for (so we keep only that)

Must keep real-time guarantees: one writer per chat for the room lease and retired
list (atomic compare-and-set); monotonic revisions with a serialized publish; the
viewer fan-out (16 viewers a chat); Stop routed to the box. Everything else is
already in, or can be, Postgres: the transcript, turn rows, leases, claims and
delivery receipts are Postgres (source of truth); the room snapshot is a cache seeded
from Postgres; usage metering, crew and hub notes and the cron triggers do not need
the object.

## Plan

**Stage A: viewer-gated object (no new infrastructure, weeks 1 to 2).**
- When no tab is watching a chat, the box does not talk to the object at all: renew,
  checkpoint and finalize go to the web Worker over HTTP (the routes already exist,
  `TURN_BOX_PATHS.renew`, `checkpoint`, `progress`, `finalize`), progress is coarse
  (checkpoint cadence, not 500 ms), and Stop reaches the box in the renew answer
  (at most 15 s).
- The object is touched at claim, finalize, cancel and when a viewer connects. The
  renew answer carries `watched`; when it turns true the box opens its socket and
  returns to fine progress.
- Cost: Worker requests rise (a 15 s renew is about 1,200 a day for five turn-hours,
  about 36,000 a month per user, a third of the per-user request budget); object
  duration for unwatched turns falls to about the boundary events.
- Exit: unwatched box-turn duration near zero; chat-object GB-s per user per day
  proportional to watched time only.

**Stage B: live hub on EC2 (weeks 3 to 6).**
- Watched time still keeps the object billed (a power user watches hours a day).
  Move viewer fan-out and the serialized publisher to a stateful service on EC2 (flat
  price, AWS credits). Browsers keep connecting to `ytimesy.com/api/agent/live`: the web
  Worker authenticates (cookie and Origin as today) and returns a pass-through
  WebSocket `fetch` to the hub, so a connection is one Worker request and no per-message
  billing. The hub authenticates the Worker with the existing HMAC signing.
- Boxes and the edge send progress to the hub; the hub keeps per-chat ordering
  (base-revision deltas, 409 then full snapshot, monotonic revisions) behind one
  process per chat (sticky by chat id) and persists nothing the Postgres snapshot
  does not already hold.
- Exit: watched-hour duration near zero; no per-second Cloudflare billing in the live path.

**Stage C: lease and loop (weeks 5 to 8).**
- Room lease as a Postgres row with conditional updates (fencing on acquire, takeover,
  resume, renew, handoff, release, cancel; the 70 s retired list; the restore hold).
- Retire the object's own model loop (the non-box path, about 3,000 lines of
  executor.ts with step receipts and the turn queue) by running those turns on boxes
  or the VM runner, then delete `ModelConversation`.
- Exit: no chat Durable Object in the turn path.

## Risks (from the code map)

- Ordering: the delta/snapshot protocol needs one serialized publisher per chat; a
  failover mid-publish needs sticky routing or a lock. Clients already resync with
  a full snapshot on every reconnect.
- Lease timing (180 s room lease, 70 s retire, 45 s Postgres lease) assumes one writer
  and monotonic clocks; check clock skew across hosts.
- Auth and reconnect: keep browsers on the same origin through the pass-through; the
  60 s re-authorization (close code 4002) must be reproduced.
- The object relies on Cloudflare features (`ctx.getWebSockets`, `serializeAttachment`,
  ping auto-response, placement hints) that need equivalents on EC2.
- Not read yet: the box-side code (turn-box-worker.ts, jobs/turn-box-ports.ts,
  forwardSocket), claude-relay.ts, the step-receipt SQL, user-hub.ts and
  y-squared-crew.ts beyond their headers. Read before Stage A.
- Deploys: boxes restart on approval; a box program change must stay compatible with
  the previous edge for one deploy (accept both transports).

## Update 2026-11-30: crew and user hub are Postgres tables

The Super agent's crew (`YSquaredCrew`, one per project, 2,100 to 2,800 GB-s a day) and the
user hub (`UserHub`, one per user, 230 to 750 GB-s a day) no longer hold state or sockets.
Both classes stay as empty shells (the infra guard refuses deleting a class).

- Crew: tables `ysq_*` (migration `20261130040000`). Every operation is one Postgres
  transaction under `pg_advisory_xact_lock('ysq:<project>')` (y-squared-crew-pg.ts), so the
  single writer is the lock. The old alarm is `ysq_wake_state.alarm_at`: a note that is due
  at once runs the wake in its own request, everything else (held-busy rechecks, retries,
  heartbeats, schedules) runs from the edge's minute cron (`runDueCrews`, which keeps
  looking every 5 s for 25 s).
- Hub: tables `user_hub_state`, `user_hub_chat`, `user_hub_signal`, `user_usage_month`.
  `seq` grows by one per change; a tab's socket (`/api/user/live`, served by the web Worker,
  user-hub-viewer.ts) sends the whole map on connect and polls the user's seq (3 s while a
  chat runs, 15 s when none does), sending only rows newer than the last seq.
- Lost with the objects: the crew's old per-thread rows (the sidebar fill, `reconcile`,
  rebuilds them) and the month's usage so far (the budget is measure-only).
