# Database load test: how many power users does a Postgres of size X carry?

A repeatable harness that runs the **real adapter functions** a turn runs in
production against a **local** Postgres 17 (Docker) with CPU and memory
limits, and measures latency, WAL, CPU, memory, connections, table bloat and
autovacuum. It answers "N users on X cpu / Y memory: pass or fail?" with
numbers, not a guess. It never reads `DATABASE_URL` and never connects to a
hosted database or any cloud service (the connection string is always
`127.0.0.1`; recovery-point storage is a temp directory).

Needs: Docker (the `postgres:17-alpine` image) and `pnpm install`.

## Run it

One cell (a size and a user count):

```
node --import tsx scripts/loadtest/run.ts --users 100 --cpus 2 --memory 1g --minutes 10
```

A sweep over sizes and user counts, writing a markdown results file:

```
node --import tsx scripts/loadtest/run.ts --sweep \
  --sizes 1g/2,4g/2,8g/2 --user-counts 10,25,50,100 \
  --minutes 5 --out docs/loadtest-results-YYYY-MM-DD.md
```

A sweep stops raising the user count for a size after its first failing cell
(`--no-early-stop` runs them all). Exit code 1 when a single cell fails.

| Flag | Default | Meaning |
|---|---|---|
| `--users` | 100 | synthetic power users |
| `--cpus`, `--memory` | 2, 1g | the Postgres container's limits (`--memory-swap` equals memory: no swap, memory pressure is an OOM kill) |
| `--minutes`, `--warmup` | 10, 30 s | measured window, discarded warm-up |
| `--concurrent` | 2 | turns each user may run at once (C; `docs/limits.md` per-user default) |
| `--shape` | `tail` | `tail`: the row shape of the box-turn-tail design (turn row `{"from": id}`, progress, checkpoints and finalize write the turn's own item rows and message rows). `whole`: the shape box turns have on `main` today (the row holds the whole array, every write sends the whole chat) |
| `--chats`, `--item-scale` | 8, 1 | chats per user; multiplies ordinary chat sizes (the 7,000-item chats keep full size) |
| `--turn-seconds` | 180 | median turn length (see "Time compression") |
| `--turn-hours`, `--peak` | 26, 1.5 | turn-hours per user per day; busy-hour multiplier |
| `--pool` | 12 | connections shared by all workers (Hyperdrive limit) |
| `--max-write-p95` | 200 | threshold, ms |
| `--seed` | 1 | everything random is seeded |

## What it does

1. **Schema**: starts the container, creates a scratch database, applies every
   file in `supabase/migrations/` in order (the same way
   `scripts/db-migrate.ts` does) after creating the Supabase roles.
2. **Data**: users, projects, workspaces, model connections and chats built
   inside Postgres (`seed.ts`): most chats 100 to 2,000 items, 12% 2,000 to
   4,000, 3% of 7,000 items (about 13 MB), items about 2 KB, 2% canvases of
   24 KB. The migrations' own triggers fill `agent_session_item` and
   `conversation_delivery` as for a real insert.
3. **Workload** (`driver.ts`), per user, `C` turn slots, each slot on a
   distinct chat (one active turn per chat is a unique index):
   - `enqueueApiTurn` (appending, with an idempotency key), `claimApiTurn`
     (`durable-object` per chat in `tail` shape; a runner-box claim loop in
     `whole` shape), then per box request an identity read
     (`readRunningApiTurnIdentity`) plus the write: `publishApiTurnProgress`
     at the interval the production writer computes
     (`turn-progress-writer.ts`, imported not copied), a
     `checkpointApiTurn` per model call (rewriting the model history, up to
     3.3 MB) followed by `renewApiTurn`, a lease heartbeat every 20 s,
     `finalizeApiTurn`.
   - Viewers: 1 or 2 tabs per user running the live socket's poll
     (`conversationDeliveryState` every 1.5 s while running, 10 s idle,
     `conversationUpdateSince` on a new revision), plus
     `agentSessionPageForOwner` and `conversationSnapshot` when a chat is
     opened and `listSidebarAgentSessions` every 30 s.
   - Background jobs: `insertJob`, `claimJobs` by id, `renewJobLease`,
     `finishJob`; two minute sweeps run `expireApiTurnLeases` and
     `claimJobs`.
   - One pool of at most 12 connections for everything, with the production
     pool's timeouts (10 s acquire, 20 s statement), installed as the process
     pool the adapters' `database()` returns.
4. **Metrics**: p50/p95/p99 per operation and per statement kind, throughput,
   WAL bytes per second (`pg_current_wal_lsn()` once a second, and
   `pg_stat_wal`), container CPU and memory (`docker stats`), connection wait
   (time in `pool.connect()`), server connection count, table and index
   sizes, dead tuples, HOT-update share, autovacuum runs, buffer cache hit
   ratio, the heaviest statements by `pg_stat_statements`, and the load
   generator's own CPU and event-loop delay (a saturated generator marks the
   cell invalid).
5. **Thresholds** (`metrics.ts`, `DEFAULT_THRESHOLDS`): worst write p95 under
   200 ms (the last write of an answer, once per answer: 300 ms); no connection wait over 1 s; mean CPU under 70% of the container's
   limit; peak memory under 90% of the limit and no OOM kill; no failed
   operations.

## What the numbers are not

- **Time compression.** A real turn is minutes long. A short run uses a
  shorter median turn (`--turn-seconds`); rates per second (progress,
  checkpoints, heartbeats) stay the same, but per-turn costs (enqueue, claim,
  finalize) are paid more often than in production. That makes a short run
  pessimistic on those and honest on the steady writes.
- **Not Supabase.** Docker on a laptop has a different disk, no IO budget
  throttling (Supabase's burst credits are what ran out in production), no
  noisy neighbours and no network hop. See the calibration section of the
  results file.
- **Not covered**: model-proxy reads per model call, `reserveApiTokens`, the
  edge Worker's own CPU, Durable Object traffic, R2, Hyperdrive's pooling
  behaviour (the pool here is client side), replication and backups.
- **State.** Each cell uses a fresh database, so bloat from a day of use is
  not modelled; the dead-tuple and autovacuum columns show only the run's own.

## Files

`run.ts` (CLI, sampling, report, sweep), `driver.ts` (workload), `workload.ts`
(shape, pure), `metrics.ts` (aggregation, thresholds, tables, pure),
`settings.ts` (sizing, pure), `seed.ts`, `postgres.ts` (container,
migrations, `docker stats`), `metered-pool.ts` (pool and statement timing).
Tests: `*.test.ts` here (run by `pnpm test`).

## One turn's own writes at 10, 1,000 and 100,000 items

```
node --import tsx scripts/loadtest/turn-cost.ts [--sizes 10,1000,100000] [--rounds 4] [--assert]
```

Starts its own container (`ytimesy-turncost-db`, port 55442), applies every
migration, and prints the median WAL bytes and wall time of `enqueue`,
`progress`, `checkpoint` and `finalize` (real adapters) per chat length. With
`--assert` the exit code is 1 when a write grows with the chat's length. The
PGlite twin that runs in the test suite is
`src/server/adapters/turn-cost-invariant.sql.test.ts`.
