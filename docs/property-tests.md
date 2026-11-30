# Property tests for past bug fixes

Each property states the rule a past fix protects, for any input, instead of the one example the fix was found with.
They are [fast-check](https://github.com/dubzzz/fast-check) tests in `tests/properties/` (run by the normal `vitest run`).

- Run: `npx vitest run tests/properties` (about 11 s for the whole directory; the three PGlite model tests take about 5 s each).
- Deterministic: a fixed seed (20261128) and a bounded number of runs (`tests/properties/support.ts`). To search wider: `PROPERTY_RUNS=2000 PROPERTY_SLOW_RUNS=200 PROPERTY_SEED=<n> npx vitest run tests/properties`. A counterexample prints its seed and path; put it into the test as a fixed example.
- Stateful code uses model-based tests: a small reference model and random command sequences against the real code (PGlite for the SQL, the real `ConversationRoom` on an in-memory Durable Object state).
- The `fast-check` dev dependency was added for this (^4.11.0; only a transitive 3.x was in the lockfile before).
- No product code was changed. Where a property failed on current code it is kept as `it.fails(...)` with a `BUG:` comment, so the suite stays green and turns red when the bug is fixed.

## Files

| file | tests | what it protects |
|---|---|---|
| `accounts-usage-stateful.property.test.ts` | 7 | VM admission lease, ChatGPT device sign-in, bookkeeping that never blocks |
| `accounts-usage.property.test.ts` | 52 | referrals, subscription accounts, usage windows and rollups, archive, retention, seals |
| `auth-verification-code.property.test.ts` | 2 | verification email sends one code, never a link |
| `conversation-room.property.test.ts` | 8 | chat coordination lock: one owner, takeover, stop, retirement by lease (Durable Object model) |
| `environment-turn-end.property.test.ts` | 7 | step receipts, stalled prepares, environment detection, chat titles |
| `failure-classifiers.property.test.ts` | 12 | failover, spent plan, context overflow, harness failures |
| `lease-queue.property.test.ts` | 8 | queued messages: never lost, never duplicated, in order (PGlite model) |
| `lease-turns.property.test.ts` | 7 | turn leases, takeover, cancel, queued sends (PGlite model over the real SQL) |
| `links-text.property.test.ts` | 15 | markdown image paths, link labels, return-to, commit identity, redaction, issue links |
| `machine-swap.property.test.ts` | 5 | machine ownership swap (never two machines for one chat), replacement slots, abandon window |
| `mentions-secrets.property.test.ts` | 7 | file chips, @mention lists, runtime secret redaction |
| `retry-ladders.property.test.ts` | 58 | retry ladders and machine failure classes: terminate, stay inside the budget |
| `shell-db.property.test.ts` | 7 | shell quoting, private directories, database connect failures |
| `transcript-client.property.test.ts` | 32 | transcript paging and the open chat's optimistic-message reducer |
| `y-squared-claude.property.test.ts` | 7 | Y² wake scheduling, image bytes, Claude Code route |

## Product bugs the properties found (not fixed here)

1. `README.md:12` (a bare file name plus a line range) gets no file chip; `docs/README.md:12` does. The URL-scheme check in `workspaceFileReference` reads `README.md:` as a scheme. (`mentions-secrets`)
2. `referralCookieValue` throws a `URIError` on a malformed `yt_ref` cookie such as `yt_ref=%`; `readFirstTouchCookie` already guards it. (`accounts-usage`)
3. `itemsKeepingFreshSend` takes any same-words message started within 5 s as already held by the server: send "continue", settle, a wake turn starts, send "continue" again, then a stale running view holding only the first copy arrives and the second send blinks out. Found by the model; confirmed. (`transcript-client`)
4. Possible: `itemsKeepingFreshSend` vouches only for the last user message, so with two fresh sends in flight and a view holding neither the earlier one is dropped. May be unreachable through the UI (a send during a run is queued). (`transcript-client`)

Seen and judged intentional, not recorded as a bug: while a dead delivery's claim is still live and the chat is idle, a new send starts its own turn at once, so a later message can be answered before the claimed one. Not tested: a late re-queue of a message another drain has already delivered (needs a claim older than 60 s).

## The list of bug fixes

Method: `git log --no-merges origin/main` (2,357 commits, 2026-09-13 to 2026-11-28) filtered by fix, bug, regression, race, lost, stuck, stale, duplicate, never, no longer, freez, hang, blink and retr gave 332 candidates; the fixes named in `docs/interruption-proofing.md`, `docs/interruption-monitoring.md` and `docs/turn-startup-incident-2026-11-24.md` were added. I read the subjects and the files each touched and kept **156** that correct a defect in product code. The rest (176) are features, UI polish, benchmark and evaluation work, docs, deploy-script changes and chat-summary commits with no defect.

**Limits of this list.** It was selected from commit subjects and file lists, not by reading every diff, and a bug fixed inside a commit whose message names none of the keywords is not on it. Bugs that were fixed together in one large commit count as one row. Two shas in the docs are not in the repository: `bc12723d` (stale-lock takeover; its rules are covered through 2dc0090c, d183cba9 and c64bf26e) and `04002d1b` (the send race, the same change as ab234946 before a rebase).

"Regression test in the fix" is the test files the fix commit itself touched; it says nothing about how good they are.

Outcome of the 156 fixes:

| outcome | count |
|---|---|
| covered by a property (the fix's rule, in general form) | 55 |
| not expressible as a property (UI or CSS behaviour, deploy or benchmark script, a deleted call, one SQL statement) | 20 |
| not covered: the fix is in database or edge runtime code that needs a runtime-level model first | 43 |
| not covered yet: a pure domain rule that can be expressed (next batch, listed below) | 38 |

Of the 156, 11 had no test file in the fix commit itself.

| sha | date | fix | regression test in the fix commit | property status |
|---|---|---|---|---|
| d91acbbb | 2026-11-28 | Super agent chat pages count the person's turns: hidden wake turns no longer fill the newest pages and hide the person's | transcript-page.test.ts, agent-session-pages.test.ts | covered: transcript-client |
| 9ead3b4a | 2026-11-28 | Super agent chat: a message the person just sent stays shown until a server view holds it (never blinks out, never twice | session-item.test.ts, session-timeline.test.ts | covered: transcript-client |
| 97958bc9 | 2026-11-28 | Start fallback: old VM keeps retrying while the copy is made (race, no double owner); start-queue overload is a calm ret | turn-interruption.test.ts, agent-session-machine-replace.test.ts | covered: machine-swap |
| 6b4c8cfb | 2026-11-28 | Start fallback: a VM the provider queue abandons is replaced after one ladder (45 s), under a shared replacement limit a | machine-replacement-slots.test.ts, swap-provider-ref.test.ts | covered: machine-swap |
| 01527240 | 2026-11-28 | Fix syntax error in the rate-limit alert module (broke the production build) | none | not expressible: syntax error in a module (build-time; the build itself is the test) |
| e2d95192 | 2026-11-27 | Error recovery: stale-build errors on lazy routes reload once or show Update available; per-route error panel with retry | app-status.test.ts, new-build-reload.test.ts | covered: transcript-client |
| d40b5e3f | 2026-11-27 | Machine ladder covers every provider-reported error class: gone VMs are replaced, retries and digest by class | api-turn-failure.test.ts, deploy-resilience.test.ts | covered: retry-ladders |
| aa7b819b | 2026-11-27 | Y² chats survive a prompt change: the thinking-binding option applies to every direct Anthropic connection, and Y²'s mod | anthropic-thinking-binding.test.ts, y-squared-images.test.ts | NOT YET COVERED: pure domain rule, expressible |
| a374bb11 | 2026-11-27 | Live updates: drop the duplicate turn start/settle hub notes (the chat's object already sends them): fewer UserHub reque | list-change-notes.test.ts | not expressible: the fix deleted calls: no behaviour left to state as a property |
| 488ff5dc | 2026-11-27 | Y² chat never listed as a thread: hidden from thread lists unless the project has Y² on (it showed as a thread titled Y² | agent-sessions-sidebar.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| d2de788a | 2026-11-26 | Machine start trouble is absorbed: 70 s guest readiness window, start failures retried 15 min with calm status, digest r | api-turn-failure.test.ts, interruption-report.test.ts | covered: retry-ladders |
| c0634b37 | 2026-11-26 | Interruptions: stopped turns whose executor died settle quietly; box lease renewals time out and retry; digest lists top | interruption-report.test.ts, interruption-faults.test.ts | covered: conversation-room, lease-turns, retry-ladders |
| 2a9af177 | 2026-11-26 | A chat machine that is busy, 5xx or silent no longer leaves a turn working in silence: calls wait for it with a calm Rec | machine-health.test.ts, turn-interruption.test.ts | covered: retry-ladders |
| c5de942f | 2026-11-25 | Canvas viewer: expanded view uses the browser's full screen (the panel's containers trap a fixed element) | none | not expressible: UI component or CSS behaviour |
| a5f9b635 | 2026-11-25 | Machine start: a provider limit is waited out, never spends the owner's hourly count, and is logged as machine.rate_limi | turn-interruption.test.ts, machine-failure.test.ts | covered: retry-ladders |
| 2ff8a745 | 2026-11-25 | Cookie banner: reserve its space so it never covers the composer or onboarding card below 1024px | consent-banner-space.test.ts | not expressible: UI component or CSS behaviour |
| 15706841 | 2026-11-25 | First screen scrolls under the cookie banner; a lost GitHub link fails setup with a Connect step | github-sign-in.test.ts, consent-banner-layout.test.ts | covered: links-text |
| f0e85bdd | 2026-11-24 | Agent: ::finished build-5 fixed the three reported defects; regression tests | agent-session-egress.test.ts, thread-model.sql.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| c64bf26e | 2026-11-24 | A turn that cannot start waits and then takes the chat's lock, and never ends red with "did not start" | api-turn-failure.test.ts, api-turn.test.ts | covered: conversation-room |
| c470fe6e | 2026-11-24 | Agent: ::finished build-8 fixed both edge cases; the new regressions failed | y-squared-model-tools.test.ts, y-squared-models.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| ab234946 | 2026-11-24 | A person's send never loses the race to a Y² wake: a send refused because a turn started between its check and its inser | queued-user-messages.test.ts, send-race.test.ts | covered: lease-queue, lease-turns |
| a1fa7ca7 | 2026-11-24 | A chat whose plan ran out stays on its fallback until the plan resets: the next turn starts on the route the last turn m | model-failover-sticky.test.ts, plan-spent.test.ts | NOT YET COVERED: pure domain rule, expressible |
| 90ec3773 | 2026-11-24 | Builder machines: a stale git index.lock no live git holds is cleared; a node_modules symlink is never committed (.gitig | git-stale-lock.test.ts, model-failover-child.test.ts | covered: retry-ladders |
| 902200ca | 2026-11-24 | Agent: ::finished build-2 fixed persistence of model settings and start-thread | y-squared-models.test.ts, thread-model.sql.test.ts | NOT YET COVERED: pure domain rule, expressible |
| 7f0879dd | 2026-11-24 | One slow renewal never ends a running turn: the lock calls read the turn's identity only, the box repeats them, and a fa | turn-box-routes.test.ts, api-turn.test.ts | covered: conversation-room, lease-turns |
| 554e8e2d | 2026-11-24 | Interruption-proofing: infrastructure failures resume with backoff for 15 minutes, never settle failed; queued-message a | canary-timeline.test.ts, interruption-report.test.ts | covered: lease-queue, lease-turns, retry-ladders |
| 5399f26c | 2026-11-24 | A queued message is never lost between being taken and its turn existing: taking only claims it, the turn's own transact | child-task-activity.test.ts, held-for-setup.test.ts | covered: lease-queue, lease-turns |
| 2a9dc00c | 2026-11-24 | read_thread and message_thread take a thread's name (ytimesy-52) as well as its id; a bad id no longer leaks a database  | thread-peer-read.test.ts, peer-threads.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| 178f9afe | 2026-11-24 | Thread chips never leave their container: the chip shrinks, the title ends in an ellipsis, the whole title is the toolti | thread-chip-overflow.test.tsx | not expressible: UI component or CSS behaviour |
| ee6b031f | 2026-11-23 | Claude Code MCP calls survive the chat object resetting: the edge sends again, up to 3 times, only what is safe to repea | claude-code-routes.test.ts, claude-relay.test.ts | covered: retry-ladders |
| dae22efa | 2026-11-23 | Box turns ride out the chat's lock answering 5xx (a deploy restarting the edge or the chat's object): the box's coordina | turn-box-ports.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| d8ee9f38 | 2026-11-23 | Deploys no longer cut running turns: a failed coordination renewal is retried inside the 30 s lease (an object restartin | turn-box-routes.test.ts, api-turn.test.ts | covered: conversation-room, lease-turns |
| cf062e49 | 2026-11-23 | Hand-off from a box no longer retires the turn: the chat's object could not acquire a handed-over turn for 70 s and fail | api-turn-failure.test.ts, conversation-room-handoff.test.ts | covered: conversation-room |
| bd31f186 | 2026-11-23 | Box turns longer than 10 minutes kept their grant: a renewal's replacement grant gets a fresh lifetime (it copied the ol | turn-box-client.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| b09efdce | 2026-11-23 | A large chat's step no longer carries its whole transcript: a turn handed from a box to its chat's object moves from the | api-turns.test.ts, model-conversation-turn-loop.test.ts | not expressible: one SQL statement in api-turns on a real database; needs a DB-level test |
| 74889d7c | 2026-11-23 | Canvas tools answer Claude Code with a short confirmation, never the document: the MCP bridge now sends the tool's model | mcp-tool-call.test.ts | not covered: other |
| 57cbb1fe | 2026-11-23 | A deploy or a brief edge outage never fails a running turn: a step whose connection the platform cut ('Network connectio | api-turn.test.ts, claude-code-turn.test.ts | covered: retry-ladders |
| 3f106978 | 2026-11-23 | Canvas tools: the fix itself (31b450fb carried only its test): the MCP bridge sends the tool's model output, canvas/show | y-squared.test.ts, canvas-read.sql.test.ts | NOT YET COVERED: pure domain rule, expressible |
| 2dc0090c | 2026-11-23 | A turn is never refused its chat's lock for its predecessor: the room retires a lease, not the turn (a box takeover, a h | api-turn.test.ts, conversation-room-handoff.test.ts | covered: conversation-room |
| d74b794d | 2026-11-22 | Error screen: a chat whose session ended reloads into sign-in instead of showing the error; JavaScript faults are never  | app-status.test.ts | not expressible: UI component or CSS behaviour |
| cf677439 | 2026-11-22 | Hand-off to the chat object queues the turn first, then changes its executor (an admitted turn's executor is immutable) | none | not covered: needs database/edge runtime (existing integration test noted) |
| 5f41c15d | 2026-11-21 | MCP on a box never fails a turn: a listing the edge could not give leaves the turn without MCP tools, kept for the turn  | box-turn-e2e.test.ts, turn-box-ports.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| 6d0760b0 | 2026-11-20 | Y² on a Claude subscription needs only configured runners: the per-user and per-chat rollout lists no longer apply to it | claude-runner.test.ts, y-mode-claude.test.ts | NOT YET COVERED: pure domain rule, expressible |
| 14d3465b | 2026-11-20 | Canvas card: read a canvas's html when it scrolls into view (a page read leaves it out), and stop calling an unread canv | canvas-card.test.tsx | not expressible: UI component or CSS behaviour |
| fd228720 | 2026-11-19 | Setup card: wait for the repository list before deciding, so it never flashes at someone who has finished setup | none | not expressible: UI component or CSS behaviour |
| d4610a42 | 2026-11-19 | Helper start: a fork that has just booted is given a few seconds to show its repository path, then the parent's path is  | subagent-writer.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| c48b63ec | 2026-11-19 | Start chat from an issue or PR uses a connected route: resolve the composer's model, never an unconnected Codex, and ope | pull-request-review-chat.test.ts | NOT YET COVERED: pure domain rule, expressible |
| c06f856e | 2026-11-19 | Y²: a viewed image's bytes never reach the card or stored transcript | api-progress.test.ts | covered: y-squared-claude |
| b55e981d | 2026-11-19 | Model picker: the reasoning card flips to the other side (or under the list) so it never leaves the screen; the menu's o | model-detail.test.tsx | not expressible: UI component or CSS behaviour |
| ae499856 | 2026-11-19 | The Super agent screen, the sidebar's loading row and failed list reads no longer depend on the chat list arriving | y-squared.test.ts, chat-list-retry.test.ts | NOT YET COVERED: pure domain rule, expressible |
| 7907a067 | 2026-11-18 | Fix verification email still sending a link: drop the link sender that overrode the code sender, and test the real optio | auth-session-policy.test.ts, auth-verification-code.test.ts | covered: auth-verification-code |
| af588ffb | 2026-11-17 | Y²: resolve a chat's crew scope when a turn starts (threads never told the crew), note settled turns before a queued one | crew-scope-store.test.ts, y-squared-crew-store.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| 9c480f39 | 2026-11-17 | Y²: a wake that fails to send is kept and retried (it was dropped until the next note), retry a lost thread note once, a | crew-alarm.test.ts | covered: y-squared-claude |
| 69e9d39b | 2026-11-17 | Helper starts: retry transient failures, keep the cause, plain-words errors | subagent-start.test.ts, session-timeline.test.ts | NOT YET COVERED: pure domain rule, expressible |
| 4f2cfa29 | 2026-11-17 | Send path: log connection failures with cause and pool stats, retry connect failures, drop the extra Y² read per send | database-scope.test.ts, dropped-connection-retry.test.ts | covered: shell-db |
| 1b1b0e5a | 2026-11-17 | Y²: never start on the Claude Code route (picker hides it, sends are refused before a turn is queued) | y-squared.test.ts, api-turns.test.ts | covered: y-squared-claude |
| d38c8c96 | 2026-11-16 | Chat push: after a merge retry, fast-forward the checkout to the merged branch so the next turn does not diverge and mer | git-proxy-merge.test.ts, git-proxy-push-refused.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| d2a1a60f | 2026-11-16 | Production preflight: a rate-limited secret list is retried and never read as 'no secrets' (it reported TOKEN_VAULT_KEY  | production-preflight.test.ts | not expressible: deploy, benchmark or script change |
| be041039 | 2026-11-16 | Turn coordination: a step that returns with the lease carried to the next step keeps renewing the room lease until its a | none | not covered: needs database/edge runtime (existing integration test noted) |
| bae8ddec | 2026-11-16 | New-build reload: a streaming turn no longer keeps a tab on an old build once nobody is watching (no prompt) | new-build-reload.test.ts | not expressible: UI component or CSS behaviour |
| af8de1cd | 2026-11-16 | Fork: retry a refused VM copy once, and log a failed fork's message and the provider's detail (the log kept only the err | conversation-recovery.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| 7ca310a0 | 2026-11-16 | Switching chats: an Updating cue and no stale spinners while the browser's saved copy waits for the server's read | chat-refresh.test.ts, agent-panel.test.tsx | covered: transcript-client |
| 497dbda3 | 2026-11-16 | Checks tab: a job that never started shows what GitHub says about it instead of 'Unknown error' | pull-request-rerun.test.ts | NOT YET COVERED: pure domain rule, expressible |
| 14746f52 | 2026-11-16 | Grok: a used-up plan is no longer read as "not eligible" (limit wording checked first; never recorded), a not-eligible c | model-failover.test.ts, xai-subscription.test.ts | covered: accounts-usage, failure-classifiers |
| 127e6a93 | 2026-11-16 | Helpers whose start failed before their turn was queued no longer show "Starting" forever: the per-minute sweep marks dr | none | not covered: needs database/edge runtime (existing integration test noted) |
| d73008ea | 2026-11-15 | Chat copy for the next turn: the executor's history mirror forwarded four of the five values a turn write reports, so th | turn-history-version.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| a8f66fb2 | 2026-11-15 | Chat transcript: only rows well away from the view skip layout, so the rows in view no longer flash in at hydration (fir | virtual-transcript.test.tsx | not expressible: UI component or CSS behaviour |
| 9dfc2854 | 2026-11-15 | Freestyle: a VM gets its 60 s idle timeout back once no background command runs on it (checked on the machine, at the co | git-changes-polling.test.ts, background-command-notices.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| 7e0aa5cd | 2026-11-15 | Replace a chat's VM that will not start: after 5 minutes of failed starts a root chat gets a new generation VM (slug -rN | agent-session.test.ts, account-deletion-generations.test.ts | covered: machine-swap |
| 653149fd | 2026-11-15 | History copy, after review: a settled turn's history is named by its message count (it no longer changes), so a later it | api-turns.test.ts, turn-history-version.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| fe3c29da | 2026-11-14 | Claude runner: the periodic transcript backup runs beside the poll loop instead of blocking it, so tool calls arriving d | claude-code-runner.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| f9ca6cce | 2026-11-14 | GitHub App client without Octokit's throttling plugin: its never-cleared 60 s Bottleneck intervals kept Durable Objects  | installation-permissions.test.ts, octokit-app-timers.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| f1060970 | 2026-11-14 | Queued messages: Send reaches a Claude Code run at its next step; a send after a turn ends no longer jumps the queue | claude-code-mcp.test.ts, api-turn.test.ts | NOT YET COVERED: pure domain rule, expressible |
| e303592b | 2026-11-14 | Canvas: no revision control or 'rev 1' label until there is a second revision; the panel behind a page is dark, never wh | none | not expressible: UI component or CSS behaviour |
| 70e3b97e | 2026-11-14 | Checkpoints: a chat whose VM was deleted is marked released and not retried until a turn gives it a new one; a workspace | session-checkpoint.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| 49644ee2 | 2026-11-14 | Recovery points for appended sends: the database copies the stored transcript (before the message) into the point under  | api-turns.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| 41cbceff | 2026-11-14 | Turn history cache: advance the chat object's copy only from the version it holds, invalidate it when request usage chan | model-conversation-turn-loop.test.ts, turn-history-cache.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| 1d5ff776 | 2026-11-14 | Secret commit guard: scan only this branch's unpushed history, not every local ref (helper result refs snapshot fixture  | project-secret.test.ts | NOT YET COVERED: pure domain rule, expressible |
| dffc1137 | 2026-11-13 | Agent: I found the lost-command bug and fixed it in the code | command-wait.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| bd4919e5 | 2026-11-13 | Retry timed-out project-secret setup and stop calling it a provider failure. | api-turn-failure.test.ts, model-failover.test.ts | NOT YET COVERED: pure domain rule, expressible |
| e1682232 | 2026-11-12 | Turn heartbeat: one failed database renewal is retried (the lease holds 45 s); only a failure lasting 20 s stops the tur | api-turn.test.ts | covered: retry-ladders |
| 034dec06 | 2026-11-12 | Notifications: a browser that refuses new Notification() no longer crashes the page into the error screen | safe-notification.test.ts | not expressible: UI component or CSS behaviour |
| 7ced4d12 | 2026-11-11 | Turn writes: after one whole-history write, send only the turn's own items again (an earlier item changed in memory made | turn-items-storage.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| 14d4e756 | 2026-11-11 | Claude gets view_image results as images (not base64 text); watcher closes stale background cards (stopped machine or pa | background-command-notices.test.ts, claude-code-bridge.test.ts | NOT YET COVERED: pure domain rule, expressible |
| d2376f95 | 2026-11-10 | Agent: The cause is a missing plan tool, and I've fixed it in code | claude-runner.test.ts, claude-code-runner.test.ts | NOT YET COVERED: pure domain rule, expressible |
| c2cf10e8 | 2026-11-10 | Fix the first-item parameter clash in the turn items writes; test the writes against real Postgres | turn-items-storage.sql.test.ts, turn-items-storage.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| 5addf304 | 2026-11-10 | Agent: I fixed the Claude background-job mismatch and two related interruption | claude-runner.test.ts, claude-code-bridge.test.ts | NOT YET COVERED: pure domain rule, expressible |
| 50bc3e2f | 2026-11-10 | Claude Code turns: a deploy resumes the step and no longer kills the claude process | claude-code-turn.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| 0674d071 | 2026-11-10 | Agent: I've implemented the fix, but it hasn't run against a real Postgres, a | active-turn-bound.test.ts, turn-items-storage.test.ts | NOT YET COVERED: pure domain rule, expressible |
| 065860f9 | 2026-11-10 | Reset usage limits at a fixed time, the way Claude does | usage-warning.test.ts, usage-windows.test.ts | covered: accounts-usage |
| 466ad6ff | 2026-11-08 | Grok plan: a 403 no longer disables the connection for good; retry after a cooldown and log what xAI said | xai-subscription.test.ts | covered: accounts-usage |
| 8b342995 | 2026-11-05 | Turns have no 30-minute deadline or 128-step cap; a failed code recovery point no longer refuses the turn | api-turn.test.ts, model-workflow-executor.test.ts | covered: environment-turn-end |
| f978b83b | 2026-11-04 | Push approval: the card never ends the turn, Push pushes server-side, cards go outdated or expire | push-approval.test.ts, agent-sessions-sidebar.test.ts | NOT YET COVERED: pure domain rule, expressible |
| ee5fd96a | 2026-11-04 | A turn ends at its answer: no commit wait for answer-only turns, "Saving changes…" instead of Stop | turn-saving.test.ts, api-turn.test.ts | NOT YET COVERED: pure domain rule, expressible |
| ab8b491a | 2026-11-04 | Chat answers no longer make folders clickable: only plausible files get a chip | workspace-file-mention.test.ts | covered: mentions-secrets |
| 8fde3b51 | 2026-11-04 | Old chats wake again: a usage settlement never refuses; agents know shell git has no credentials | lean-helpers.test.ts, usage-admission-decisions.test.ts.snap | NOT YET COVERED: pure domain rule, expressible |
| 420883fc | 2026-11-04 | Stuck chats email the owner; bookkeeping never blocks the user (AGENTS.md) | infrastructure-usage.test.ts, machine-wake-failures.test.ts | covered: accounts-usage-stateful |
| 30219a80 | 2026-11-04 | A completed turn's heartbeat no longer aborts its publication | api-turn.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| e4ecaadc | 2026-11-03 | Metadata guard: wake and retry a machine that does not answer | guest-network-guard.test.ts | NOT YET COVERED: pure domain rule, expressible |
| ce8a701e | 2026-11-03 | Detected npm install without a lockfile no longer writes one into the repository | environment-detection.test.ts | covered: environment-turn-end |
| c7c04308 | 2026-11-03 | Smooth deploys: tabs reload onto the new build, stale chunks recover, smoke check with rollback, deploy blips not emaile | owner-alerts.test.ts, new-build-reload.test.ts | covered: transcript-client |
| aaac6a5b | 2026-11-03 | API turn: a Stop after an early reply no longer waits out a slow VM | api-turn.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| 64ea3acb | 2026-11-03 | Setup catch-up: the running chat's machine is never touched; the agent only gets a note | fresh-machine-setup.test.ts | NOT YET COVERED: pure domain rule, expressible |
| 333f1dbb | 2026-11-03 | Fresh machine: install folders (.venv, node_modules) never block the chat's branch switch | fresh-machine-setup.test.ts | NOT YET COVERED: pure domain rule, expressible |
| f52d877c | 2026-11-02 | API token safety budget: never applies to prepaid plans (Grok plan, Claude Code, Codex); counts about bytes/3 as tokens  | api-turn-failure.test.ts | NOT YET COVERED: pure domain rule, expressible |
| ea1983af | 2026-11-02 | Turn commits: a bare reply ("Yes, do that.") no longer becomes the commit subject; the chat title does | turn-commit.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| df05def1 | 2026-11-02 | Failover: subscriptions before paid keys, skip a spent fallback, never show Claude Code's API errors as replies | claude-code-failover.test.ts, claude-code-stream.test.ts | covered: failure-classifiers, retry-ladders |
| 8b3abb18 | 2026-11-02 | Model picker opens on the chosen model's own section (Codex, Claude Code, Grok plan or its provider), never the mixed 'A | picker-view.test.ts | not expressible: UI component or CSS behaviour |
| 8b2d28c3 | 2026-11-02 | Composer: a harness's model list never falls back to another harness's models (Codex showed the Grok plan's models while | model-capabilities.test.ts | not expressible: UI component or CSS behaviour |
| 64ece218 | 2026-11-02 | Owner alerts: when the database claim fails, dedupe in the shared Workers cache and still send once, instead of never al | owner-alerts.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| 4b308641 | 2026-11-02 | ChatGPT sign-in: a pending login left by the earlier bug (no longer opens) is replaced by a fresh sign-in instead of fai | codex-device-login.test.ts | covered: accounts-usage-stateful |
| 2e6d2777 | 2026-11-02 | Fix ChatGPT sign-in never completing: the pending login was re-sealed without its user binding after the first 'not appr | codex-device-login.test.ts | covered: accounts-usage-stateful, accounts-usage |
| 01308f05 | 2026-11-02 | Long runs never stop on compaction: count ciphertext by its tokens, carry the provider's measurement into follow-up runs | api-agent-context.test.ts, api-agent-runtime.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| c568edb5 | 2026-11-01 | Environment setup: save what is verified, never publish setup chats, title them | environment-setup.test.ts, environment-setup-chat.test.ts | NOT YET COVERED: pure domain rule, expressible |
| a421a261 | 2026-11-01 | Environment setup never blocks a project, and shows its progress live | environment-build-progress.test.ts, environment-detection.test.ts | NOT YET COVERED: pure domain rule, expressible |
| 6995358d | 2026-10-31 | Launch fixes: desktop auto-open, tool colors, sidebar spinner, same-chat queue, GitHub retry, PR author/body, PR review, | add-project.test.ts, agent-orchestration.test.ts | covered: links-text, transcript-client |
| 31356e87 | 2026-10-28 | Report the harness's own step failures as such, never as provider failures | api-turn-failure.test.ts, model-agent-loop-long-turn.test.ts | covered: failure-classifiers |
| 7657ad92 | 2026-10-27 | Unattended runs never close a reported problem as intended | rigor.test.ts | NOT YET COVERED: pure domain rule, expressible |
| 38c95bf5 | 2026-10-27 | Keep the desktop relay open and never leave Desktop or Terminal blank | workspace-desktop.test.ts, workspace-desktop.test.ts | NOT YET COVERED: pure domain rule, expressible |
| a2c1b9eb | 2026-10-26 | Draw again only the transcript rows whose data changed | unchanged-items.test.ts | covered: transcript-client |
| 96707668 | 2026-10-22 | Retry a transient model step failure on the same route before failing over | model-failover.test.ts, api-turn-failover.test.ts | covered: failure-classifiers |
| 71e59eba | 2026-10-22 | Fix the code point racing the baselines' status; keep create admissions unreused | usage-admission-create.test.ts, code-point-beside-baseline.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| 599af596 | 2026-10-22 | Never await another request's pending catalog or token read | codex-subscription.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| 26bdc0d8 | 2026-10-22 | Let read-only helpers read the checkout, never write it or read secrets | subagent-reader.test.ts, detached-command.test.ts | NOT YET COVERED: pure domain rule, expressible |
| 259fa0ca | 2026-10-22 | Never offer the agent you are writing to as an @mention | agent-mentions.test.ts, mention-chips.test.tsx | covered: mentions-secrets |
| 6c3daedb | 2026-10-21 | Fill the lanes to the page height, fix clicks under pointer capture, scroll narrow lanes from today | none | not expressible: UI component or CSS behaviour |
| 5b9ee8de | 2026-10-21 | Never redeliver a child report a waiter already took | agent-task-event-delivery.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| 46464757 | 2026-10-21 | Open .git to readers with sudo when the builder does not own it, and never block the reader on it | none | NOT YET COVERED: pure domain rule, expressible |
| 40dff7c7 | 2026-10-21 | Checker fails only on stated requirements; probes and unsure no longer send good work back | checker-brief.test.ts, checker-verdict.test.ts | NOT YET COVERED: pure domain rule, expressible |
| 32eb3521 | 2026-10-21 | Create fixed /tmp builder directories private and refuse pre-created ones | posix-command-private-directory.test.ts, reader-workspace-machines.test.ts | covered: shell-db |
| 1b708c58 | 2026-10-21 | Redact lifecycle hook output and stop promising the agent never sees secrets | harness-lifecycle-hooks.test.ts, secret-request-tool.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| c5647b92 | 2026-10-20 | Release the VM's memory token whenever a step ends, from any isolate | fork-vm.test.ts, api-turn.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| c4e03a52 | 2026-10-19 | Retry draft PRs as normal PRs where the plan has no drafts | github-pull-request.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| 500534e8 | 2026-10-17 | Fix lean path handling and give each patched file its own card verb | tool-activity.test.ts, lean-helpers.test.ts | NOT YET COVERED: pure domain rule, expressible |
| 39c372dc | 2026-10-17 | Compact and retry a step the provider rejects for its context size | api-turn-failure.test.ts, model-agent-loop-overflow.test.ts | covered: failure-classifiers |
| 2eb3c739 | 2026-10-17 | Continue structured history after a stop, failure or model change | browse-models.test.ts, image-placeholders.test.ts | NOT YET COVERED: pure domain rule, expressible |
| 64577fd6 | 2026-10-15 | Never push cleared memory back from an old VM clone | memory-repo-git.test.ts | NOT YET COVERED: pure domain rule, expressible |
| ccff9a0c | 2026-10-14 | Never reuse a chat whose first send is still in flight | agent-session-reuse.test.ts, harness-task-guidance.test.ts | covered: environment-turn-end |
| 75507b78 | 2026-10-14 | Retry dropped model streams in durable step mode | api-agent-runtime.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| 74ad944c | 2026-10-14 | Report a failed workspace diff instead of showing no changes | workspace-explorer.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| 659d12ac | 2026-10-14 | Only reuse chats that never got a machine | agent-session-reuse.test.ts, api-send-idempotency.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| 64ec623c | 2026-10-14 | Recover workspaces stuck queued when setup never starts | stale-workspace-queue.test.ts, project-workspace.test.ts | covered: environment-turn-end |
| 1d2be3fc | 2026-10-14 | Replace a dropped response's partial text when its step is retried | api-agent-runtime.test.ts | NOT YET COVERED: pure domain rule, expressible |
| 56776267 | 2026-10-13 | Stop retrying a spent Codex plan allowance and say when it resets | codex-subscription-transport.test.ts, codex-subscription.test.ts | covered: failure-classifiers |
| b6f81c5f | 2026-10-12 | Reasoning levels for OpenRouter models; hide -pro duplicates; VM admission lock as an expiring lease | usage-admission-lock.test.ts, api-model-reasoning.test.ts | covered: accounts-usage-stateful, accounts-usage |
| 561aa5ba | 2026-10-12 | Fix new chats freezing on Thinking; meter VM usage on the edge executor | none | not expressible: fix lives in component refs and effects (workspace-home.tsx) |
| 326741d8 | 2026-10-12 | Settings redesign, git-based diffs, and fixes that blocked new chats | wait-until-running.test.ts, api-turn-failure-workspace.test.ts | NOT YET COVERED: pure domain rule, expressible |
| e327097e | 2026-10-09 | Show Codex sign-in when its login is revoked, and track plan changes | api-turn-failure.test.ts, codex-subscription.test.ts | covered: failure-classifiers |
| 7c0656e7 | 2026-10-09 | Stop cutting long model streams at two minutes; avoid stale model sockets | edge-model-endpoint.test.ts, evaluation-openai-sol.test.ts | covered: retry-ladders |
| 58d01a4f | 2026-10-09 | Restrict edge model endpoints, fix assistant-prefill history, and explain OpenRouter age confirmation | api-turn-failure.test.ts, provider-confirmation.test.ts | NOT YET COVERED: pure domain rule, expressible |
| 5530a680 | 2026-10-09 | Retry failed model request starts four times with backoff | api-agent-runtime.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
| 4c08e63c | 2026-10-06 | Benchmark OMP harness changes against competitor gap baseline | none | not expressible: deploy, benchmark or script change |
| e60fe0a1 | 2026-09-15 | Key sibling traces by the repo area the turn actually touched. | project-context.test.ts | NOT YET COVERED: pure domain rule, expressible |
| 7813190c | 2026-09-15 | Retry agent copies after Freestyle rewrites the VM-cap error. | agent-session.test.ts, failure-message.test.ts | NOT YET COVERED: pure domain rule, expressible |
| 2e6abe18 | 2026-09-15 | Retry snapshot copies when Freestyle still reports the VM cap. | agent-session.test.ts, failure-message.test.ts | covered: machine-swap |
| 998e8282 | 2026-09-13 | Capture failed turn errors and retry with full-access sandbox. | login-status.test.ts | not covered: needs database/edge runtime (existing integration test noted) |
