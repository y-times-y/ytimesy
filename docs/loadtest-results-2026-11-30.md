# Database load test: first short sweep (2026-11-30)

Harness: `scripts/loadtest/` (README there). Real adapters, real migrations
(149), local Docker `postgres:17-alpine`, one 12-connection pool. This is a
**short, noisy first sweep**, meant to prove the harness and give an order of
magnitude, not a capacity answer.

## Machine and settings

- Apple M2 Pro (12 cores), 16 GB RAM, macOS 25.5; Docker Desktop VM with 12
  CPUs and 7.7 GB. The load generator (Node) ran on the same machine as the
  database container.
- **The machine was shared**: host load average was 17 to 29 on 12 cores
  during the runs (other agent sessions). Every number below carries that noise.
- The "8g" container is capped by the Docker VM (7.7 GB); it is not a real 8 GB
  test. It never used more than 3% of its limit anyway.
- Shape `tail` (`YTIMESY_TRANSCRIPT_TAIL=all`, turn row `{"from": id}`), 2
  concurrent turns per user, duty from 26 turn-hours a day x 1.5 busy-hour
  factor (81% busy), 4 chats per user, ordinary chats scaled to 0.25 (so 25 to
  1,000 items; the 3% biggest chats stay 7,000 items / 13 MB), median turn **40 s**
  (time-compressed, see README), 1 minute measured after a 15 s warm-up, pool 12,
  seed 1. Databases were 77 to 240 MB: everything fits in memory at every size.
- Thresholds: worst write p95 < 200 ms, connection wait < 1 s, mean CPU < 70% of
  the limit, memory peak < 90% with no OOM, no errors.

## Results

Sweep 1 (stops raising users after a size's first failure):

| size (mem / cpu) | users | result | worst write p95 ms (kind) | max conn wait ms | CPU mean | mem peak | WAL MB/s | server conns |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1g / 2 | 10 | PASS | 55 (finalize) | 15 | 6% | 18% | 0.54 | 9 |
| 1g / 2 | 25 | FAIL | 231 (enqueue) | 107 | 19% | 36% | 1.64 | 14 |
| 4g / 2 | 10 | FAIL | 399 (finalize) | 200 | 29% | 6% | 0.51 | 13 |
| 8g / 2 | 10 | FAIL | 371 (finalize) | 11 | 21% | 3% | 0.43 | 11 |

Repeat of 4g / 2 with every count run (later, host load lower):

| size | users | result | worst write p95 ms (kind) | max conn wait ms | CPU mean | mem peak | WAL MB/s | server conns |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 4g / 2 | 10 | FAIL | 569 (finalize) | 240 | 25% | 6% | 0.47 | 13 |
| 4g / 2 | 25 | FAIL | 913 (finalize) | 166 | 41% | 14% | 1.39 | 14 |
| 4g / 2 | 50 | PASS | 156 (finalize) | 70 | 25% | 14% | 3.20 | 14 |

Full per-operation tables are printed by every run (`run.ts`); the headline
operations at 1g / 2, 10 users: progress p95 6.6 ms, checkpoint 25 ms, enqueue
44 ms, finalize 55 ms, viewer poll 4.3 ms.

## What this shows

- **Not monotonic, so not a capacity number.** 4g / 2 failed at 10 and 25 users
  and passed at 50; 1g passed at 10 while 4g and 8g did not. More memory cannot
  make the same load slower; the difference is host contention (load average
  above 17) and very small samples (a minute at 10 users holds about 25
  finalizes, so "p95" is roughly the maximum). Treat pass/fail at these counts
  as unresolved. A real answer needs an idle machine and `--minutes 5` or more.
- **What does look stable**: in `tail` shape the steady writes are cheap (progress
  p95 under 40 ms in every cell) and the cost is in the per-turn statements:
  `finalize` (rewrites the chat's `items` column once per turn, which on a
  7,000-item chat is the 13 MB write) and `enqueue` (copies the chat into the
  recovery point and the turn row on this branch of `main`). Those two set the
  worst p95 in every failing cell. Median finalize was 15 to 120 ms.
- **Memory and connections**: no cell came near the memory limit (peak 36% of 1g
  at 25 users) and no cell had a connection wait over 240 ms; the 12-connection
  pool was busy (server connections 9 to 14) but not the limit at 50 users.
- **WAL** scaled about linearly with users: 0.5 MB/s at 10, 1.4 to 1.6 at 25, 3.2
  at 50 (4g). Extrapolated, 100 users would be near 6 MB/s: above production's
  observed 0.17 to 2.35 MB/s, because the workload is 1.5x peak and the turns
  are compressed (more per-turn writes per minute).
- **Finding on `main`** (from reading the code, not from this sweep): box turns
  (`executor = "node"`) are enqueued with the whole-array row shape (`items`
  holds the chat), and `boxWriteTurn`, which the test `box-turn-tail.test.ts`
  imports, does not exist on `origin/main` (it is on
  `origin/feat/claude-turns-on-boxes`, commit 4a4a10f2). `--shape whole`
  measures that shape: in a 3-user smoke run the database grew 26 to 74 MB in 24
  s against 26 to 36 MB for `tail`, and checkpoint/progress p95 were 10 to 30
  times higher. It was not part of this sweep.

## What it does and does not prove

Proves: the harness runs the production adapter code against the real schema
end to end, measures per-operation latency, WAL, CPU, memory, connections, and
tells the two write shapes apart.

Does not prove: how many users a Supabase instance carries. No per-size
capacity claim should be made from this file.

## Calibration problem (a laptop is not a Supabase instance)

Docker on an M2 has an NVMe-class disk, no IO-budget throttling (Supabase's
burst credits are what ran out in production), no noisy neighbours, no network
between the app and the database, and 2 "CPUs" that are much faster than a
shared-core Micro. Absolute milliseconds and the CPU percentage do not transfer;
only ratios between configurations and shapes do, and only after calibration:

1. Run the harness at the user count production has now (the owner plus agents,
   1 to 2 users at the incident-week intensity: `--users 2 --concurrent 4`) on the
   same shape production runs (`--shape whole` today).
2. Compare to production's own observations: WAL **0.17 to 2.35 MB/s**, **17
   connections**, **72% CPU** on the current instance. Scale `--turn-hours`,
   `--peak` and `--concurrent` until the harness reproduces the **WAL rate**
   (a software property, independent of hardware) within about 20%.
3. The CPU and latency ratio then follows: factor = production CPU (72%) / harness
   CPU at that matched WAL, per container size. Apply it to projections: a size
   carries N users when harness CPU x factor stays under 70% and WAL stays under
   the plan's IO baseline (Micro 11 MB/s, Small 22, Medium 39, Large 79 MB/s).
   WAL is the trustworthy axis; use CPU only through the factor.
4. For IO, run a cell with a dataset larger than memory (`--item-scale 1
   --chats 8`) so reads miss the cache, and limit the container's disk with
   `--device-write-bps` (add to `postgres.ts`) to the instance's baseline.

## Next runs

On an idle machine: 1g/2, 2g/2, 4g/2 at 10/25/50/100 users, 5 minutes each,
`--turn-seconds 180`, both shapes, three seeds; then the calibration above.
