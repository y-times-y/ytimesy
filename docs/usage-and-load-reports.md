# Usage and load reports

Two read-only operator scripts that measure the scale plan
(docs/scale-100-power-users.md). Neither changes anything.

## Cloudflare usage: `scripts/usage-report.ts`

```
CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... \
  node --import tsx scripts/usage-report.ts [--days 7] [--users 100] [--month]
```

The token needs Account Analytics read and Workers Scripts read. It queries the
GraphQL Analytics API (`durableObjectsPeriodicGroups`,
`durableObjectsInvocationsAdaptiveGroups`, `workersInvocationsAdaptive`) and the
Durable Object namespace list (to turn namespace ids into class names).

Per UTC day it prints Durable Object duration (GB-s) and requests by class,
ytimesy Worker requests and CPU seconds by script (scripts whose name starts with
`--worker-prefix`, default `ytimesy`), the daily budget, the ratio over it, and a
verdict. Budgets are the per-user monthly figures times `--users` over 30 days
(4,000 GB-s, 10,000 DO requests, 100,000 Worker requests, 300 CPU seconds per user).
`--users 1` shows what one user may use.

`--month` queries from the 1st of the UTC month and projects it against the
included allowances (400k GB-s, 1M DO requests, 10M Worker requests, 30M CPU ms),
printing the date each would be exceeded (the real date if already crossed).

Reading it: "within budget" is up to 70% of the daily budget, "close to budget" up
to 100%, otherwise "N.Nx over budget". The incident-week baseline was 75 to 220
times over on duration; the plan's exit is each resource at 1.0x or lower at the
W0 activity level. Allowances are for the whole account; the report counts only the
prefixed scripts for Worker requests and CPU, so other Workers on the account add
to what Cloudflare bills. Dataset and field names follow Cloudflare's GraphQL
schema; if a field is rejected the error is printed verbatim.

## Database load: `scripts/db-load-report.ts`

```
PROD_DATABASE_URL=... node --import tsx scripts/db-load-report.ts [--seconds 30]
```

Same inputs as `scripts/backup-production-db.ts` (and it refuses a URL that is not
production). The session is read-only. It prints:

- WAL bytes per second over the window (`pg_current_wal_lsn` at start and end),
  with the percentage of the Micro, Small and Medium disk baselines (11, 22, 39 MB/s).
- Active statements at three snapshots (start, middle, end), grouped, literals
  removed.
- Sizes and estimated rows of the hot tables.
- Connections by state against `max_connections` and the 15 pooler connection
  baseline.
- A verdict line. Exit code 2 means a stop.

WAL is only part of disk IO (data files and checkpoints come on top), so a size is
called comfortable only when WAL uses at most half its baseline. Run it during a
busy period; a 30 s window in a quiet minute proves nothing. Run it three times
and use the highest.

## Thresholds that mean stop

Stop adding users, and fix before continuing, when any of these holds:

- Database WAL over 39 MB/s (the Medium baseline), or over 50% of the baseline of
  the size we actually run on, in a busy window. Supabase throttles disk IO past
  its baseline, which stalls every turn.
- Connections at 90% of `max_connections`, or active statements piling up (the
  same statement active in all three snapshots with a longest age over 30 s).
- Any Cloudflare resource over 5x its daily budget at the current user count
  (the W1 exit is 5x less than the baseline), or the `--month` projection crossing
  an allowance before the 20th of the month. Overage bills cash.
- Month-to-date already past an allowance: stop new load, there is no free path
  left this month.

Between 1x and 5x over on Cloudflare is a "keep cutting" signal (W1, W2), not a stop,
while the user count stays near one. Re-run both reports after every deploy that
claims a reduction and record the numbers in the plan.
