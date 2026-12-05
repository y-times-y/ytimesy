# Implicit invariants

Properties the code relies on but never states, each with where it is
assumed and how strongly it is known. Every area file uses the same five
statuses:

- **model-checked**: holds in a bounded exhaustive model of the real statements in their real order (`tests/invariants/bounded-explorer.ts`, breadth first). That proves the model within its bounds, not the code.
- **enforced by construction**: a database constraint, trigger, single statement or single-threaded owner (a Durable Object's synchronous SQLite) makes the violation impossible to write.
- **tested**: an existing example test exercises it, nothing more.
- **unverified**: read in the code, not checked.
- **counterexample**: a shortest violating trace, pinned by a passing characterization test. Where possible the test replays the trace on the real code or SQL (PGlite, `node:sqlite`, the real migration).

TLC (TLA+) is not installed here, so the models are TypeScript and run in
Vitest: `pnpm vitest run tests/invariants/`. Property tests derived from past
bug fixes are another thread's work and are not repeated here. No production
system was touched.

## Areas

| Area | File | Invariants | Model-checked | By construction | Tested | Unverified | Counterexamples |
|---|---|---|---|---|---|---|---|
| Turn lifecycle: claim, lease, takeover, hand-off, Stop, settle | [turn-lifecycle.md](invariants/turn-lifecycle.md) | 13 | 3 | 3 | 1 | 3 | 3 |
| Production deploy lock and rollback | [deploy.md](invariants/deploy.md) | 5 | 0 | 0 | 0 | 3 | 2 |
| Queued messages, steers, wake notes | [message-delivery.md](invariants/message-delivery.md) | 9 | 0 | 0 | 4 | 3 | 2 |
| Chat-to-machine ownership, replacement, retention deletes | [workspace-ownership.md](invariants/workspace-ownership.md) | 7 | 1 | 1 | 0 | 3 | 2 |
| Y² crew wakes, subscription rotation, idempotency keys | [crew-and-rotation.md](invariants/crew-and-rotation.md) | 13 | 0 | 6 | 0 | 3 | 4 |
| Usage windows, referral resets, rollups, schema | [usage-and-schema.md](invariants/usage-and-schema.md) | 11 | 1 | 5 | 0 | 2 | 3 |
| **Total** | | **58** | **5** | **15** | **5** | **17** | **16** |

DB-01 and DB-02 restate TURN-07 and KEY-01 and are not counted twice.
TURN-01..03 also have example tests (`src/server/adapters/interruption-faults.test.ts`)
and are counted once, as model-checked.

## Counterexamples, most important first

| ID | One line | Reachable today | Severity |
|---|---|---|---|
| TURN-04 | The lease sweep's requeue and its failing update are separate statements, so a box turn whose lease turns 45 s old between them fails ("The worker disconnected") instead of moving to another box. | yes | medium |
| VM-05 | Storage retention decides from a VM listing and an idle read taken before its deletes, so a 7-day-idle chat reopened during a sweep loses its running machine mid-turn. | yes (rare) | high impact |
| DB-07 | `usage_daily` sets a deleted project's rows to NULL under a unique index, so deleting a second project used the same day with the same model fails. | yes | medium |
| MSG-05 | Remove and Edit succeed on a message a delivery already took; it is answered unchanged. | yes | medium |
| CREW-04 | Y²'s steer leaves a "Y² sent this" mark that swallows the person's next direct message to that thread within the hour. | yes | medium |
| TURN-06 | A hand-off the chat object stored but the admission job saw fail is released, reclaimed under a new lease and refused by the object; the turn fails after 3 minutes. | conditional (deploy resets) | medium |
| DEP-02 | A failed deploy decides to roll back and rolls back in separate steps, so it can replace another deploy's good build. | conditional (overlapping deploys) | medium |
| DEP-01 | The deploy lock can be held twice (an empty lock file read as stale, two stale takeovers) and excludes nothing across machines. | conditional | medium |
| VM-02 | Recovery paths write a chat's machine blindly, overriding a compare-and-swap replacement, so a turn can work on a machine the chat no longer names. | conditional | medium |
| ROT-03 | Removing an account in two statements loses to a concurrent activation, and the removed account keeps serving turns. | conditional | medium |
| MSG-01 / DB-06 | A delivery that stalls past the 60 s claim TTL delivers its message a second time when the other delivery's batch ends with a different message. | conditional | medium |
| TURN-05 | A stopped turn whose executor died shows "The worker disconnected". | yes | low |
| CREW-06 | Each retry of a failing wake counts against the user's 600-a-day cap. | yes | low |
| USG-02 | Of two concurrent blocked starts, the one after the referral reset is refused although the window is open. | yes | low |
| KEY-03 | A retried wake gets a new idempotency key, so a wake that did land is sent again. | conditional | low |

## Recommended order of fixes

1. TURN-04 and TURN-05: run `expireApiTurnLeases`' three statements in one transaction. A minimal fix with its failing-first test is on branch `ytimesy/fix-lease-sweep-transaction`, not deployed.
2. VM-05: re-check the chat and the VM right before each retention delete.
3. DB-07: merge or cascade `usage_daily` rows on project delete (a migration).
4. MSG-05 and MSG-01: fence queued-message claims (Remove/Edit refuse a claimed row; `enqueueApiTurn` deletes only rows still carrying this delivery's claim).
5. DEP-01..03: a deploy lock shared across machines.

No product code was changed on this branch.
