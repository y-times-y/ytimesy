# Usage windows, referral resets, rollups and schema invariants (USG-, DB-)

Scope: the per-user 5-hour and weekly usage windows and their resets
(`src/server/adapters/infrastructure-usage.ts`), referral rewards spent as
resets, the daily usage rollup (`src/server/adapters/usage-rollup.ts`), and
the uniqueness, foreign key and NULL rules in `supabase/migrations` that the
code relies on. "Enforced by construction" here means the DDL in the
migration chain states it. Whether a migration has been applied to
production was not checked (no production database was touched); the
rollout state is in PLAN.md#supabase-and-github-workflow.

Run: `pnpm vitest run tests/invariants/usage-referral-model.test.ts tests/invariants/schema-usage-daily.sql.test.ts`.
The schema test runs the real migration file on PGlite.

| ID | Invariant | Assumed in | Status |
|---|---|---|---|
| USG-01 | One referral reward buys one reset: concurrent blocked starts never spend two rewards for one exhausted window. | `redeemReferralResetIfBlocked` re-reads the windows under `pg_advisory_xact_lock(81738420)`; `redeemReferralCredit` `for update skip locked` | model-checked (`usage-referral-model.test.ts`) |
| USG-02 | A start held back only by an exhausted window, whose window another start has just reopened, is admitted. | `assertUsageWindowsOpen` (referral branch); the auto-reset branch re-reads under the lock for exactly this reason | **counterexample** (model) |
| USG-03 | A reservation counts in the window that is open at its own `created_at`. | The window-start CTE runs in the reservation's statement, so both use one `now()` | enforced by construction (same statement) |
| USG-04 | A window reset counts what still-open holds already used (`carried_micro_usd`), so a running machine is charged only for what it adds after the reset. | `resetUsageWindows` | unverified (read only) |
| USG-05 | Each settled turn adds to `usage_daily` exactly once, on the UTC day it was created. | `recordTurnUsage` with `usage_turn_counted` | at most once: enforced by construction (primary key, `on conflict do nothing`). At least once: unverified (TURN-12). A turn that runs past midnight counts on its first day, by design |
| DB-01 | A chat has at most one queued or running turn. | `api_turn_one_active` | enforced by construction (same as TURN-07, not counted again) |
| DB-02 | A send's idempotency key is unique within its chat. | `api_turn_idempotency` | enforced by construction (same as KEY-01, not counted again) |
| DB-03 | A queued message is one inbox row (`queued-user:<message id>`) across all chats. | `agent_peer_inbox.id` is the primary key (global, not per chat); `queueUserMessageWhileRunning` `on conflict(id)` | enforced by construction. The id comes from the client (`idempotencyKey`), so two chats sent the same id share one row; real ids are random UUIDs |
| DB-04 | One live Y² chat per project; one Claude and one Codex slot and one Grok connection per user; an account is added at most once per provider. | `agent_session_one_y2`, `claude_subscription` primary key `user_id`, `agent_account` primary key `(user_id, provider)`, `model_connection_one_xai_subscription`, `subscription_account unique (user_id, provider, external_id)` | enforced by construction; every single-row read of a slot (`readSlot`) depends on these |
| DB-05 | A referral grants at most one reward per role. | `referral_reward unique (referred_user_id, role)` | enforced by construction |
| DB-06 | A user message appears at most once in a chat's transcript. | `sessionHoldsUserMessage` (`alreadySent`), restore's transcript check | **counterexample**: not enforced, since `agent_session_item` is keyed by `(session_id, position)` and nothing makes `item_id` unique. The witness is MSG-01's test |
| DB-07 | Deleting a project never fails because of usage bookkeeping. | `usage_daily.project_id references project(id) on delete set null`, with the unique index `usage_daily_key` over `coalesce(project_id, zero uuid)` | **counterexample** (real migration on PGlite) |
| DB-08 | A user's or chat's deletion removes the rows that name it. | `on delete cascade` on `agent_peer_inbox.recipient_id`, `agent_task_command_receipt.parent_session_id`, `usage_turn_counted.user_id`, `y_wake_day.user_id`, `infrastructure_usage_window.user_id`, `referral_reward.user_id` | enforced by construction (for the tables listed; not every table was checked) |

## Counterexamples

### DB-07: the second project deletion of the day fails

Shortest trace (`schema-usage-daily.sql.test.ts`, on the real migration):

1. A person used projects P and Q on the same day, with the same model and source (one `usage_daily` row each).
2. They delete P. Its row's `project_id` becomes NULL.
3. They delete Q. Its row would become NULL as well, with the same `(user, day, provider, model, source, zero uuid)` key as P's row, so `usage_daily_key` refuses it and the whole `delete from project` fails.

It also fails for one project when an unassigned row with that key already
exists. Can it happen today? Yes: `deleteProjectForOwner` is a plain
`delete from project`, and cleaning up several repositories in one sitting
is exactly this. Effect: "Delete project" fails with a database error.
Usage bookkeeping blocks a user action, which AGENTS.md forbids. Severity:
medium. Fix direction (not applied, a migration): fold the deleted
project's rows into the unassigned row before the delete (a `before delete`
trigger on `project`, or the delete path), or drop `on delete set null` for
a cascade if per-project history may go with the project.

### USG-02: two starts, one reward, one wrongly refused

Shortest trace (`usage-referral-model.test.ts`): both starts read the window
exhausted outside the lock. Start 1 spends the reward and resets the window
under the lock. Start 2 re-reads under the lock and finds the window open
with nothing to redeem. `redeemReferralResetIfBlocked` returns false, and
`assertUsageWindowsOpen` throws "usage window exhausted" although the window
is open. Today: yes, when two sends or wakes of a blocked user with a reward
start together (a Y² wake and a person's send, for instance). Effect: one
spurious refusal; a retry succeeds. Severity: low. Fix direction: return
"open" from the locked re-read and admit, as the auto-reset branch does.

## Not covered

- The fleet caps and budget admission (`fleetInfrastructureUsage`, the `infrastructure_usage_total` trigger).
- Usage adjustments and the owner's reset tools.
- The migration chain as a whole: only the constraints cited above were read.
