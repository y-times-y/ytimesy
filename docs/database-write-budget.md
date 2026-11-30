# Database write budget

Why the database must never be exhausted by use, what bounds its write volume
now, and what is still open. Written 2026-11-30 after Supabase's Disk IO
budget warning and the 2026-11-29 overload (CPU at 95%: sign-in, the thread
list and the Super agent failed).

## What happened (measured on production, read-only)

- The database was **891 MB**. It was never full of data. The limit that ran
  out is the plan's **Disk IO budget** (Micro compute, shared CPU).
- `pg_stat_statements` showed **309 GB of write-ahead log (WAL) since
  2026-10-27**, 340 times the database's size. Nine statements of the form
  `update api_turn set items=…` were 98% of it, 1 to 8 MB of WAL per call.
- Cause: a progress write replaces the chat's whole `agent_session.items` JSON
  value, and Postgres rewrites a whole JSON value whenever any part of it
  changes. So a write costs the **size of the chat**, not the size of the
  change. A turn that runs longer, or a chat that lives longer, makes every
  later write dearer.
- One chat dominates: the Super agent chat is **13 MB in 7,064 items**; the
  next is 4.4 MB; 16 of 604 chats are over 1 MB. In that chat 45% is 53 canvas
  pages stored inline (about 140 KB each), 28% tool output, 16% messages.

## What bounds it now

| Layer | What it does | Where |
|---|---|---|
| Per turn | A turn waits at least 20 times its own write time, and longer for bigger chats (250 ms to 30 s). | `src/server/services/turn-progress-writer.ts` |
| **Global write budget** | The database's own log counter (`pg_stat_wal`) is read at most every 30 s per isolate. Over the budget, **every** progress writer waits 2x, 5x or 15x longer (capped at one minute). Under it, nothing changes. Total write volume is therefore bounded however many turns or users there are: busier means slower live updates, never a full database. A failed or stale reading means no slowdown. | `src/domain/write-pressure.ts`, `src/server/services/write-pressure.ts` |
| Alert | Three readings in a row at 5x or more email the owner (once an hour) with the likely cause. Each change of step is logged as `db.write_pressure`. | same, kind `write-pressure` |
| One sweep at a time | The stale-lease sweep takes an advisory lock and cannot hold a connection for more than 2 minutes (#86). | `src/server/adapters/api-turns.ts` |
| Distinct locks | Every advisory-lock key is named in `advisory-locks.ts`; a test fails on a duplicate or a raw number. (The sweep once shared the usage ledger's key, so a long sweep would have blocked every machine start and turn admission.) | `src/server/adapters/advisory-locks.ts` |
| Honest errors | A busy database answers 503 "try again" on the GitHub routes, not "reconnect GitHub" (#85). | `src/server/http.ts` |

**The budget** is `YTIMESY_WAL_BUDGET_MB_PER_MIN`, default **12** (the
long-run average was about 6; today's measured rate is about 2). Steps: under
1x the budget no change; 1x to 2x: waits double; 2x to 4x: five times; over
4x: fifteen times. Raise it after upgrading the database's compute; lower it
if the IO budget still warns.

## Runbook: Supabase warns about Disk IO, or the app slows

1. `node --env-file=.env --import tsx scripts/db-wal-report.ts` (read-only):
   the statements with the most WAL, the biggest chats, the WAL counter.
2. Search the edge logs for `db.write_pressure`: the factor and the measured
   MB a minute show whether the budget engaged.
3. If one chat dominates (as on 2026-11-29), that chat's size is the problem:
   see "Still open".
4. Last resort for an acute incident: set `YTIMESY_WAL_BUDGET_MB_PER_MIN` lower
   (for example 4) and deploy; every writer slows at once. Supabase compute
   can be raised in its dashboard (Micro to Small doubles CPU and memory).

## Still open (needs a decision; each lowers the cost of a write itself)

The budget caps the total. These reduce what each write costs, so the cap is
reached later. In order of effect for the least change:

1. **Keep big payloads out of the chat's JSON.** Canvas pages and long tool
   output are 73% of the worst chat. Storing each once, by reference, makes the
   hot value small. Decision: old canvas revisions stay viewable (kept in a
   blob table) or only the latest few are kept.
2. **Do not store the Super agent's empty wake turns.** 649 of its turns
   answered `NOTHING_TO_REPORT`; they are hidden and carry no information.
   Decision: drop them when they settle, or keep a one-line stub.
3. **One row per item as the source of truth** (`agent_session_item` is
   already a mirror kept by a trigger). Progress writes would touch only the
   changed item, so cost no longer grows with the chat. This is the change that
   makes the cost independent of scale; it touches every reader of
   `agent_session.items`, so it is staged behind a flag.

## Not measured

- Disk IO in IOPS: Supabase does not expose it through any API we can read, so
  WAL is the proxy. If the warning returns with WAL under budget, lower the
  budget and look at read volume (`db.egress_summary` in the edge logs).
- The right default budget on a larger plan: the number was chosen from the
  measured average (6 MB a minute) and the incident's behaviour, not from a
  published limit.
