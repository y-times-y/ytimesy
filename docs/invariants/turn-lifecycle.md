# Turn lifecycle invariants (TURN-)

Scope: a turn from queue to settlement: claim, lease and renewal, takeover
by another box, hand-off to the chat's Durable Object, Stop, settlement and
its usage record. The SQL lives in `src/server/adapters/api-turns.ts`; the
object side in `src/server/edge/executor.ts`; the hand-off in
`src/server/adapters/turn-start.ts`.

What "model-checked" means here: a bounded exhaustive search
(`tests/invariants/bounded-explorer.ts`, breadth first, so every
counterexample is a shortest one) over an abstract model whose steps are the
real statements in the real order, each predicate copied from its `WHERE`
clause. It proves the property for the model within its bounds, not for the
code. TLC is not installed on this machine (Java 21 is, `tla2tools.jar` is
not); a plain explorer in Vitest was cheaper to keep green than a Java
toolchain in CI. Where possible the shortest witness is also replayed on the
real SQL in PGlite (`tests/invariants/turn-lease-sweep.sql.test.ts`).

Run: `pnpm vitest run tests/invariants/` (12 turn tests, about 15 s).

| ID | Invariant | Assumed in | Status |
|---|---|---|---|
| TURN-01 | Once a box turn has been claimed under a new lease, no write (renewal, checkpoint, progress, finalize, abandon) under any earlier lease is accepted. | Every writer's `where id=$1 and lease_id=$2 and state='running'` (`RENEW_TURN_LEASE_SQL`, `checkpointApiTurn`, `publishApiTurnProgress`, `finalizeApiTurn`, `abandonApiTurn`) | model-checked (1,956 states, 2 boxes, 2 takeovers, hung renewals, zombie boxes); also tested by `interruption-faults.test.ts` (2) |
| TURN-02 | A renewal that hangs and lands after the lease lapsed never makes the lease fresh again. | `RENEW_TURN_LEASE_SQL` repeats `apiTurnLeaseFreshSql()` (database clock) | model-checked; tested by `interruption-faults.test.ts` (5) |
| TURN-03 | A turn moves out of `queued`/`running` at most once, and a settled turn never changes state again. | Every settling statement requires `state='running'` (or `queued` in `cancelApiTurn`) | model-checked; tested by `interruption-faults.test.ts` (7) |
| TURN-04 | A box turn whose box stopped renewing, that was not asked to stop and has takeovers left (`run_attempts < MAX_BOX_TURN_TAKEOVERS`), is requeued for another box, never failed. | `expireApiTurnLeases` runs `requeueInterruptedBoxTurns` first so that its failing update finds no such turn | **counterexample** |
| TURN-05 | A turn the user asked to stop whose executor died settles as stopped (`cancelled`, no error), never as "The worker disconnected". | `expireApiTurnLeases` runs `settleStoppedAbandonedTurns` before its failing update | **counterexample** |
| TURN-06 | A turn handed to its chat's Durable Object is run by that object or claimed again; it is never left running with no executor until lease expiry fails it. | `admitQueuedTurnsWith` releases the claim when the hand-off throws ("it still runs exactly once") | **counterexample** (admission-job path); model-checked with no counterexample for the web Worker path, which retries once with the same lease |
| TURN-07 | A chat has at most one turn that is `queued` or `running`. | `enqueueApiTurn`, claim order, `cancelApiTurn`; unique partial index `api_turn_one_active` (`supabase/migrations/20260927203000_api_turns.sql`) | enforced by construction (database constraint) |
| TURN-08 | An admitted turn's executor (`node` or `durable-object`) changes only while it is `queued`. | `handClaimedApiTurnToObject` queues before it changes the executor; trigger `api_turn_executor_immutable` (`20261008120000_api_turn_executor.sql`) | enforced by construction (trigger) |
| TURN-09 | Every lease comparison (fresh, stale, takeover, expiry) uses the database's clock, so a box or Worker clock skew can neither keep a dead lease alive nor expire a live one. | `apiTurnLeaseFreshSql`, `requeueInterruptedBoxTurns`, `settleStoppedAbandonedTurns`, `expireApiTurnLeases` (all `now()` in SQL) | enforced by construction (no caller-supplied time in any lease predicate). Clock skew still matters for liveness only: a box whose clock is off by more than 60 s cannot claim (`x-ytimesy-ts`, `docs/turn-runner-boxes.md`) |
| TURN-10 | A stop requested while a turn runs is never lost: the turn settles `cancelled` whichever of finalize, the sweep or the object sees it first. | `finalizeApiTurn` (`case when cancel_requested then 'cancelled'`), renew/checkpoint refuse a cancelled turn, `settleStoppedAbandonedTurns` | tested (`interruption-faults.test.ts` (10)); its sweep path is broken by TURN-05 |
| TURN-11 | After a takeover, the old box's tool calls stop reaching the workspace. | `turn-box-vm-routes.ts` checks the grant's lease when each call starts | unverified: a call already running on the VM when the lease moves keeps running while the new box starts (at most one per lost box; the new box closes it as "interrupted, check the workspace first", `docs/turn-runner-boxes.md` step 4) |
| TURN-12 | Each settled turn is counted in usage exactly once. | `finalizeApiTurn` then `recordTurnUsage`; `usage_turn_counted` primary key with `on conflict do nothing` | at most once: enforced by construction. At least once: unverified. The count is a separate statement after the settling commit and nothing backfills it, so a process that dies between the two loses that turn's usage row. Low severity, and bookkeeping (it must not block the turn) |
| TURN-13 | A chat object's waiting turn renewed by `refreshWaitingApiTurns` is still owned by that object. | `refreshWaitingApiTurns` (no freshness or `cancel_requested` predicate, unlike renewal) | unverified, likely benign: only the object holding that lease calls it, and object turns are never taken over. It can revive an object turn that was stale for 45 s to 3 min, and it delays `settleStoppedAbandonedTurns` for a stopped waiting turn |

## Counterexamples

### TURN-04: a recoverable box turn is failed instead of taken over

Shortest trace (model and real SQL):

1. Box A claims the turn, then stops renewing (it died or lost its network).
2. 44 s later the sweep (`expireApiTurnLeases`, run every minute by the edge's `reconcile` job and every second by the Node worker) runs `requeueInterruptedBoxTurns`: the lease is not 45 s old yet, nothing is requeued.
3. The lease turns 45 s old during the round trips that follow (`settleStoppedAbandonedTurns`, then the failing update). Each is its own statement with its own `now()`.
4. The failing update (`heartbeat_at < now()-interval '45 seconds'`, any `run_attempts`) fails the turn.

Evidence: `turn-box-lease-model.test.ts` (shortest trace asserted) and
`turn-lease-sweep.sql.test.ts`, which runs the real `expireApiTurnLeases`
and ages the heartbeat right after the requeue statement returns. The turn
ends `failed` with `run_attempts = 0`, and the chat gets "The worker
disconnected". A control run without the crossing requeues it.

Can it happen today? Yes, for box turns (`YTIMESY_BOX_TURN_USERS`): every
lost box turn crosses 45 s once, and the gap between the two statements is a
few database round trips (tens of ms through Hyperdrive) out of a 1 s to
60 s sweep cadence. Expect it on a small fraction of box losses, more under
database latency. Effect: the user sees the turn fail with "The worker
disconnected" instead of resuming silently on another box. Severity: medium
(visible failure of work that was designed to recover; nothing is lost from
the saved checkpoint). Fix direction (not applied): run the three statements
in one transaction (`now()` is the transaction's start time), or exclude
`executor='node' and run_attempts < max and not cancel_requested` from the
failing update. The model with one transaction has no counterexample to
TURN-01..05 (579 states).

### TURN-05: a stopped turn shows "The worker disconnected"

Same shape: the user pressed Stop, the box died, and the lease turns 45 s
(3 min for an object turn) old between `settleStoppedAbandonedTurns` and the
failing update, which has no `not cancel_requested`. The same happens with
no timing at all whenever `settleStoppedAbandonedTurns` throws: its error is
swallowed (`.catch(() => {})`) and the failing update then takes the stopped
turns too. Evidence: both test files. Today: yes (box and object turns).
Effect: the production 2026-11-25 19:37 symptom that
`settleStoppedAbandonedTurns` was written to remove comes back for these
turns, an error instead of a clean stop. Severity: low.

### TURN-06: a hand-off the object stored but the caller saw fail strands the turn

Shortest trace (`turn-object-handoff-model.test.ts`):

1. The admission job claims the turn (lease 1) and calls the chat object's `startTurn`.
2. The object stores lease 1 in `turn_loop`, then the call fails for the caller (the object is reset by a deploy, or the reply is lost).
3. `admitQueuedTurnsWith` releases the claim (`releaseClaimedApiTurn`): queued again, lease cleared.
4. The next admission claims it again (lease 2) and calls `startTurn`. The object holds lease 1 for the same turn and answers false (`active.leaseId === turn.leaseId`). The caller only logs "lease expiry will fail it".
5. The object's next step claims by lease 1, finds no row and ends its loop ("unavailable").
6. Nobody renews lease 2. After 3 minutes `expireApiTurnLeases` fails the turn: "The worker disconnected".

Can it happen today? Conditional. It needs a failure the caller sees after
`beginTurn` stored the turn, and a reclaim before the object's first step.
The admission job (`background-jobs.ts`, `startClaimedTurn`) does not retry,
so one reset suffices there. Deploys reset Durable Objects, and the
dispatched fallback admission runs right after the failed one. The web
Worker's direct path retries once with the same lease, which the object
accepts; the model finds no counterexample there when one reply is lost (it
does not model two consecutive failures). Effect: the user's message fails
after about 3 minutes and must be resent. Severity: medium, most likely
during deploys. Fix direction (not applied): have `startTurn` accept a new
lease for the same turn when its stored lease is no longer the row's, or
have the caller not release when the outcome is unknown.

## Not covered

- Box claim fairness (FIFO by `created_at`, admission lock 81738419). Read, not modelled.
- Claude Code parked turns (`renewParkedClaudeTurn`, room lease in the chat object). Not modelled; their 3-minute window differs.
- Model failover (`failover` column) and step receipts (`model_workflow_step`).
- Durable Object alarm retries and receipt-based lease rotation in `claim` (`executor.ts`): read; the rotation fences a zombie attempt the same way TURN-01 does, but it is not in the model.
- Liveness under fairness is checked only in TURN-06's model (actors act before a minute passes).
