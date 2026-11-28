# Crew wakes, subscription rotation and idempotency keys (CREW-, ROT-, KEY-)

Scope: the Y² crew's wake policy and guards (`src/server/edge/y-squared-crew-store.ts`,
`crew-alarm.ts`, `y-squared-crew.ts`, `src/server/services/y-wake-gate.ts`,
`y-wake-delivery.ts`, `docs/y.md`), the rotation of subscription accounts
(`src/server/adapters/subscription-accounts.ts`), and the idempotency keys
that the turn, message and VM areas do not cover.

Run: `pnpm vitest run tests/invariants/crew-wake.test.ts tests/invariants/rotation-remove-model.test.ts`.
The crew tests run the real store on `node:sqlite` (as
`y-squared-crew-store.test.ts` does) and the real gate and delivery with
stub adapters. The rotation finding is a bounded model.

| ID | Invariant | Assumed in | Status |
|---|---|---|---|
| CREW-01 | A project gets at most 60 ordinary wakes an hour and 120 urgent ones (`CREW_WAKES_PER_HOUR`, `CREW_URGENT_WAKES_PER_HOUR`), and at most 48 proactive items per rolling day. | `takeWake` reads and writes `wake_state` in one synchronous call | enforced by construction (one Durable Object per project, synchronous SQLite: no interleaving inside `takeWake`); the numbers are tested in `y-squared-crew-store.test.ts` |
| CREW-02 | At most one wake is in flight per project: the alarm sends one, and new notes fold into the next. | One alarm slot (`rearm`), `pending` flag | enforced by construction (same object), with one exception: CREW-05 |
| CREW-03 | A user gets at most `Y_WAKES_PER_USER_PER_DAY` (600) wakes a day across projects. | `consumeUserWake`: one `insert … on conflict do update set wakes=wakes+1 returning` | enforced by construction as a counter (atomic, no lost update), but see CREW-06 for what it counts. A failed write lets the wake through, as bookkeeping must |
| CREW-04 | A message the person sends a thread directly always reaches Y² (a wake, or a line in the next one), except one Y² itself sent. | `noteY2Sent` marks before Y² sends; `takeY2Sent` consumes a mark when the thread's next start note arrives (60 min TTL) | **counterexample** |
| CREW-05 | A wake that steers into Y²'s running turn is read by that turn. | `deliverY2Wake`: stage, then "still busy" counts as delivered | unverified. When the turn's last step already read the mailbox but the turn has not settled, the staged row waits until Y²'s next turn reads its inbox: late, not lost |
| CREW-06 | The per-user daily cap counts wakes Y² received. | `yWakeGate` runs (and counts) before `send`; `runCrewAlarm` retries a failed send 8 times | **counterexample** |
| ROT-01 | Switching accounts moves exactly one account into the slot and the slot's account into the waiting rows, never losing or duplicating a credential. | `activateSubscriptionAccount`: one transaction, slot and waiting row `for update` | enforced by construction (transaction with row locks) |
| ROT-02 | A turn's account never changes under it while it runs. | `prepareTurnAccount` skips a switch while another of the user's turns runs | unverified, and not meant for `rotateAfterLimit`: it switches the slot for every running turn of the user once one turn hits a limit. That is intended, since the old account is limited for all of them. `SWITCH_SETTLE_MS` ignores a limit reported right after a switch |
| ROT-03 | An account the person removed never serves another turn. | `removeSubscriptionAccount`: read the slot's id, then delete the waiting row by id (two statements, no transaction) | **counterexample** (model) |
| ROT-04 | Limit and reset times compare like with like. | `limitedUntil` is written from the Worker's `Date.now()` and compared with `Date.now()`; `activated_at` is database time compared with Worker time (`SWITCH_SETTLE_MS`) | unverified; skew between Cloudflare's and Supabase's clocks is seconds at most, against minutes-long windows |
| KEY-01 | A send replayed with the same message id never creates a second turn. | Unique partial index `api_turn_idempotency (session_id, idempotency_key)` (`20261005160000_agent_pr_repair.sql`); the gate's `existing` lookup; `api_turn` rows are never deleted except with their chat | enforced by construction. MSG-01 is the case where two different keys cover the same message |
| KEY-02 | A command receipt (`agent_task_command_receipt`) is processed once per parent and request id. | Primary key `(parent_session_id, request_id)`; `processing`/`done` check constraint | enforced by construction for the row. Whether the side effect runs once after a worker dies in `processing` is not checked here |
| KEY-03 | A retried wake carries the same idempotency key as the attempt it retries, so a send that did land is not repeated. | `enqueueWake` keys the send `wakeMessageId(y2:<chat>:<at>)` with `at = next.lastWakeAt` | **counterexample** |

## Counterexamples

### CREW-04: Y²'s steer swallows the person's next direct message

Shortest trace (`crew-wake.test.ts`): a thread is working. Y² steers it
(`message_thread`, mode `steer`). `markSent` writes a `y2_sent` mark, but the
steer joins the running turn, so no start note uses the mark. The turn
settles. Twenty minutes later the person messages that thread directly. Its
start note consumes Y²'s leftover mark as if Y² had sent it, so Y² is
neither woken nor told. The control runs the same sequence without the mark
and wakes Y². The same happens when Y²'s send fails after `markSent`, and,
for the `null` mark of `start_thread`, with any new thread the person starts
within the hour. Today: yes (steering is the default mode for a working
thread). Effect: Y² does not learn that the person redirected a thread and
may send conflicting instructions. Severity: medium. Fix direction (not
applied): mark only sends that start a turn, or consume the mark by message
id instead of by thread.

### CREW-06: retries of a failing wake spend the daily cap

Shortest trace: a wake's send throws (`Turn start failed.`). `runCrewAlarm`
hands it back and retries, 8 tries in all, and each try calls the gate
first, which counts a wake. The result is 8 counted and 0 delivered. Today:
yes, whenever Y²'s turn start fails (a connection problem, a refused route).
Effect: a day of failing wakes reaches the 600 cap and Y² goes quiet for the
rest of the UTC day after the cause is fixed. Severity: low. Fix direction:
count after a successful send, or refund on failure.

### KEY-03: a retried wake is a new wake

`takeWake` sets `next.lastWakeAt = now`, and the retry's `now` is later, so
the retry's `wakeMessageId` differs from the first attempt's. A send that
committed its turn but failed for the caller is therefore sent again, with
the same events. Today: conditional on such an ambiguous failure
(`sendComposerMessage` throwing after `enqueueApiTurn` committed). Effect:
Y² narrates the same changes twice, in an extra turn on the person's plan.
Severity: low. Fix direction: keep the first attempt's key in `wake_state`
until the wake is sent.

### ROT-03: a removed account stays connected

Shortest trace (`rotation-remove-model.test.ts`):

1. The person removes waiting account X; removal reads the slot (A).
2. A turn start activates X: X moves into the slot, A into X's former row, whose id becomes A's.
3. Removal deletes the waiting row with X's id and finds none.

X now serves every turn. Today: conditional. The window is one round trip,
during a turn start that picks X (higher priority, or A limited). Effect:
an account the person disconnected, perhaps one they no longer want used,
keeps serving their turns until they remove it again. Severity: medium,
rare. Fix direction: do the removal in one transaction with the same row
locks as activation.

## Not covered

- Crew schedules (`schedule` tool, missed and DST handling): tested by `crew-proactive.test.ts`, not re-derived here.
- Grok slot specifics and token refresh locking (`for update` in token refresh is assumed, not read).
- Usage attribution to the account that served a turn (`recordAccountUsed`) when another turn's `rotateAfterLimit` switches mid-turn.
