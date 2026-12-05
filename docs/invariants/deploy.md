# Deploy invariants (DEP-)

Scope: the production deploy (`scripts/deploy-production-from-secret.ts`,
which runs `scripts/deploy-production.ts`), its lock (`scripts/deploy-lock.ts`,
also used by `scripts/infra.ts` per stack and stage), its smoke check and
rollback (`scripts/production-deploy-steps.ts` `rollbackDecision`). No
deploy, lock or rollback was run against production for this audit; the
models are abstract and the one real-code test uses a temporary file.

Run: `pnpm vitest run tests/invariants/deploy-lock-model.test.ts`.

| ID | Invariant | Assumed in | Status |
|---|---|---|---|
| DEP-01 | At most one production deploy is past `acquireDeployLock("production")` at a time. | `deploy-production.ts` (comment: two overlapping deploys rolled each other back, 2026-11-04) | **counterexample** |
| DEP-02 | A failed deploy's rollback never replaces a build that another deploy made live and that passed its smoke check. | `rollbackDecision` ("superseded" when the live version is not this deploy's) | **counterexample** |
| DEP-03 | The lock excludes every deployer that can reach production. | `deploy-lock.ts` doc comment: "every agent session and the owner deploy from it" (this machine) | unverified, and doubtful: the lock is a file in the deploying user's home directory, and each chat now has its own VM, so two chats deploying at once never see each other's lock |
| DEP-04 | Production is only deployed from a checkout that contains `origin/main`. | `vite.config.ts` refuses a checkout without `origin/main` (AGENTS.md; override `YTIMESY_ALLOW_UNVERIFIED_SOURCE=1`) | unverified here (read, not tested) |
| DEP-05 | A deploy never waits for running turns, and a turn interrupted by it resumes from its checkpoint. | `scripts/running-turns-check.ts` (a report, never a reason to wait); Durable Objects restart on deploy | unverified as a whole. Box turns are covered by TURN-01..04. TURN-06 is a deploy-time way to lose a turn |

## Counterexamples

### DEP-01: two deployers hold the lock

Two shortest traces (`deploy-lock-model.test.ts`):

- From a clean start: deployer 1 creates the lock file exclusively (`flag: "wx"`), which leaves it empty until the write lands. Deployer 2 gets `EEXIST`, reads the empty file (`readHolder` returns null), treats the holder as gone and overwrites the file. Deployer 1's write lands, and both proceed. The real `acquireDeployLock` reproduces the decisive step: given an empty lock file and a liveness check that calls every pid alive, it takes the lock (`the real acquireDeployLock takes over…`).
- After a crashed deploy left its lock: both deployers read the dead holder, both overwrite (no exclusive create on takeover), and both proceed.

Can it happen today? Conditional and unlikely on one machine. The first
window is microseconds, and the second needs a stale lock plus two starts
within the same moment. Across machines the lock gives no exclusion at all
(DEP-03), so two chats deploying together overlap whatever the timing.
Effect: the 2026-11-04 incident (each deploy replaces the other's Workers
mid smoke check, and both roll back). Severity: medium, rare. Fix direction
(not applied): take the lock over by renaming a fresh exclusive file into
place, or with an exclusive create of a second, takeover file. For
exclusion across machines, lock somewhere shared: a database advisory
lock, or a Cloudflare-side check.

### DEP-02: a rollback undoes another deployer's good build

Shortest trace (`rollbackModel`):

1. A reads live `v0` as its previous version, then uploads. Its smoke check fails.
2. A reads the live version, sees its own upload and decides to roll back.
3. B (another machine, or a lock overlap from DEP-01) uploads its build and passes its smoke check.
4. A rolls back to `v0`, replacing B's build.

`rollbackDecision` checks "still mine" and the rollback acts in a separate
step. An overlap that starts before A reads `previous` loses B's build in
the same way. Can it happen today? Only when two deploys overlap (DEP-01 or
DEP-03), so conditional. Effect: a shipped fix silently disappears from
production with no error from B (the 2026-11-12 class of incident). Severity:
medium. No fix inside the rollback is complete without exclusion; with
exclusion this becomes impossible.

## Not covered

- `scripts/infra.ts` (Alchemy plan/deploy) shares the lock module, so DEP-01 applies per stack and stage. Not modelled separately.
- Smoke check content and secret upload ordering.
- npm publish of `packages/ytimesy-cli`.
