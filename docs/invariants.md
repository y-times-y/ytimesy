# Implicit invariants

Properties the code relies on but never states, each with where it is
assumed and how strongly it is known. Every area file uses the same five
statuses:

- **model-checked**: holds in a bounded exhaustive model of the real statements in their real order (`tests/invariants/bounded-explorer.ts`, breadth first). That proves the model within its bounds, not the code.
- **enforced by construction**: a database constraint, trigger or type makes the violation impossible to write.
- **tested**: an existing example test exercises it, nothing more.
- **unverified**: read in the code, not checked.
- **counterexample**: a shortest violating trace, pinned by a passing characterization test. Where possible the test replays the trace on the real SQL (PGlite).

TLC (TLA+) is not installed here, so the models are TypeScript and run in
Vitest: `pnpm vitest run tests/invariants/`. Property tests derived from past
bug fixes are another thread's work and are not repeated here.

## Areas

| Area | File | Invariants | Model-checked | By construction | Tested | Unverified | Counterexamples |
|---|---|---|---|---|---|---|---|
| Turn lifecycle: claim, lease, takeover, hand-off, Stop, settle | [turn-lifecycle.md](invariants/turn-lifecycle.md) | 13 | 3 | 3 | 1 | 3 | 3 |
| Production deploy lock and rollback | [deploy.md](invariants/deploy.md) | 5 | 0 | 0 | 0 | 3 | 2 |
| Queued messages, steers, wake notes | not yet audited | | | | | | |
| Chat-to-machine ownership, replacement, retention deletes | not yet audited | | | | | | |
| Y² crew wake caps and dedupe, subscription rotation, idempotency keys | not yet audited | | | | | | |
| Usage windows, referral resets, rollups, schema uniqueness and foreign keys | not yet audited (TURN-07, TURN-08 and TURN-12 cover three schema facts) | | | | | | |

TURN-01..03 also have example tests in `src/server/adapters/interruption-faults.test.ts`; they are counted once, as model-checked.

## Counterexamples, most important first

| ID | One line | Reachable today | Severity |
|---|---|---|---|
| TURN-04 | The lease sweep's requeue and its failing update are separate statements, so a box turn whose lease turns 45 s old between them fails ("The worker disconnected") instead of moving to another box. | yes (box turns) | medium |
| TURN-06 | A hand-off to the chat object that the object stored but the admission job saw fail is released and reclaimed under a new lease, which the object refuses. The turn then fails after 3 minutes. | conditional (deploy resets) | medium |
| DEP-02 | A failed deploy decides to roll back and then rolls back in a separate step, so it can replace another deploy's good build. | conditional (needs overlapping deploys) | medium |
| DEP-01 | The deploy lock can be held twice: a reader between the exclusive create and its write, or two takeovers of a stale lock. It also excludes nothing across machines (DEP-03). | conditional | medium |
| TURN-05 | A stopped turn whose executor died shows "The worker disconnected" when its lease lapses between the two sweep statements, or when the stop settlement throws. | yes | low |

## Recommended first fix

TURN-04 and TURN-05 together: run `expireApiTurnLeases`' three statements in
one transaction, so all three see one `now()`. The model of that change has
no counterexample. Next, make the deploy lock shared across machines (DEP-03),
which also removes DEP-01 and DEP-02. No product code was changed in this
audit.
