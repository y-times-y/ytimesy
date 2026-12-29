# Helpers (delegation) for chats on this computer

What `agent` and `agent_send` do for a chat on the person's computer, on both
routes, and what is not built. Read with [local-claude-parity.md](local-claude-parity.md)
and [local-execution.md](local-execution.md).

## What the cloud's tools do (the spec to match)

`agent` starts a helper chat in the background with a self-contained brief;
`agent_send` steers, queues to, interrupts or stops one (`subagent-tools.ts`).
Roles: writer (edits code on its own fork and returns a patch), researcher and
reviewer (read-only on the parent's workspace), checker. Admission (depth,
live children, tree size, budget) is checked first; a refusal is a tool error
telling the agent to do the work itself. A report arrives as a message to the
parent; a reader may be waited for (`wait`). Stop on the parent cascades.

## What exists on a computer, by mode

A helper is a chat the **edge** opens and starts (its database stays there); the
computer runs it like any chat of its own (a writer in a worktree beside the
repository, `forkWriterWorkspace`; its report frees that worktree after a
grace period, `local-helper-forks.ts`).

**Dependencies in a new worktree.** Git leaves out ignored folders, so a new
worktree (a chat's own, a writer's fork, a fork added back) has no
`node_modules` and the project's tests cannot run there. When the worktree is
made, each `node_modules` folder of the checkout it came from (the top and
workspace packages up to three levels down) is linked into the same place, if
the nearest lockfile (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`,
`bun.lock(b)`, `npm-shrinkwrap.json`) is byte-identical in both. A differing
lockfile, no lockfile, or a `node_modules` already there is left to the agent's
own install. Git must not see the link as a change, and a `node_modules/` rule
matches folders only, so the link's path is added to the repository's own
`.git/info/exclude` (never committed). Rule and code:
`src/server/jobs/worktree-dependencies.ts`.

| Chat | Harness route (Codex plan, keys) | Claude Code route |
|---|---|---|
| Server holds the chat (the flag off, the owner's mode today) | Works: `device-turn-ports.ts` gives the turn the edge's helper port plus the computer's own deps | **New:** `local-delegation.ts` serves `mcp__ytimesy__agent`, `agent_send` and `agent_models` on the turn's loopback MCP server, then Claude's own Task tool is switched off (the same line the cloud has) |
| Content stays on the computer (content-free under local-first, or local-only) | Works: the app's own helper store (`local-helpers.ts`), see below | Works: the same, over the same tools; Task stays off |

The deps a computer needs are one function, `deviceSubagentToolDeps`
(`device-subagent-deps.ts`), used by both routes, so a helper starts the same
way whichever route the lead runs on. A helper runs on its lead's route and
model unless the lead chooses another of this computer's models
(`modelChoices`; [local-execution.md](local-execution.md), "Choosing a helper's
model"), so a lead on one route may have helpers on the other.

## How the Claude Code route gets the tools

1. The turn asks the edge for its chat's tree (`subagent` port, `tree`): that
   is the parent record the tools need. If the edge will not name it, no
   delegation is served this turn.
2. `subagentTools` is built with the computer's machines, the chat's worktree
   as the workspace, the turn's abort signal and the shared deps. Only `agent`,
   `agent_send` and `agent_models` are served, all or none.
3. They join the canvas, memory and `ask_user` tools on the loopback server;
   `localClaudeConfig` sees them offered and adds Task, Agent, TaskOutput and
   TaskStop to `--disallowedTools`, and the appended prompt names `agent`.
4. A stopped turn aborts the tools' waiting calls (the same signal).

A helper's report reaches the lead the way it does on the harness route: the
edge queues it as a message to the lead, and the computer starts the lead's
next turn. An app killed mid-helper leaves the helper interrupted at the next
launch (the notice the chat store already writes); nothing is started again by
itself.

## What the real runs showed (2026-12-08)

Hidden app, throwaway stack and database, the owner's real `claude` login and
a copy of the Codex CLI login (`scripts/ademark/real-claude-proof.ts` steps
`delegate`, `parallel`, `stopcascade`; `real-codex-proof.ts --delegate`).

- **Claude Code route, a chat the server holds:** `mcp__ytimesy__agent` ran,
  built-in Task was not used, the helper (a Claude Code chat on this computer)
  answered, the lead replied `HELPER-COUNT:2` in 30 s. Two helpers started in
  one message both reported (`BOTH:ALPHA-OK,BETA-OK`). A Stop on the lead while a
  helper ran `sleep 117` left no `sleep` process and the helper idle.
- **Two defects found by the first runs, both fixed:** a helper on the Claude
  route never filed its report (the lead's `wait` ran into the CLI's tool
  limit; `fileHelperReport` now sets the report with finalize), and the CLI's
  own MCP tool limit was shorter than a helper wait (`MCP_TOOL_TIMEOUT` is set
  to 11 minutes when the tools are served).
- **Harness route (Codex plan), a chat the server holds:** a reader helper was
  awaited and its answer returned (`HELPER-COUNT:3`); a writer helper made
  `helper-made.txt` in its own worktree and its report reached the lead
  (`WRITER-DONE`), the file is in the lead's checkout.
- **A chat whose content stays on the computer** (`content_home='device'`,
  what `YTIMESY_LOCAL_FIRST` registers on a first send once the server says so,
  and local-only): the model had no `agent` tool and said so. This is the gap
  below, and it is the mode the product is heading to.
- **A guess that was wrong:** that a chat's first message looks content-free
  until the server answers (`contentStaysHereNow` returns the send's
  expectation first) and so loses its helpers. Waiting for the answer before
  the helper decision would delay the model start the local send is built to
  not delay (`device-turn-e2e.test.ts` pins it), and the proof chat was
  content-free for real (`content_home='device'` in the database), so nothing
  was changed.
- **Writers on the Claude route** filed a text report only and their files
  stayed in their own worktree. Fixed 2026-12-25: a writer works in its fork of
  the lead's checkout and its patch reaches the lead with its report, and a
  reader looks at the lead's own checkout
  (`device-claude-code-helper.test.ts`).

## Helpers in the app's own store (content stays on the computer)

A chat whose content stays here (content-free under local-first, or local-only)
has no helper store at the edge: it serves no helper port for it
(`device-content-ports.ts`) and the server must never hold a helper's words.
Its helpers live in the app's own store instead, and the cloud's tools run over
it unchanged.

**Design.**

- A helper is a chat of the app: a row in the new sealed `local_helper` table
  (migration 6: id, root chat, parent, running flag, and a sealed record with
  title, brief, role, budget, workspace, task state, step count) and the chat
  rows every chat has (its items and messages are the turn's own writes).
  `listChats` leaves helpers out of `chats` and lists them apart under
  `helpers` (parent id, role, state, interrupted), so no sidebar, search or
  Super agent thread list shows one as a thread. The live (browser) list leaves
  them out too.
- A helper's report wakes its lead as a hidden wake start ("Agent 1 (role)
  finished: ...", `isLocalHelperReportMessage`, one rule with the cloud's
  report event in `isInternalChildTaskMessage`): the page shows the helper's
  finish card, never a message from the person. A browser reads a computer
  chat's helpers with the live `helpers` op (`CHAT_READ_OPS`; the store
  answers each helper's list row and last few turns, `LocalHelperReads`), so
  the web's agents list and finish cards match the app's. An older app answers
  `unsupported` and the web shows none.
- `LocalHelperHost` (`local-helpers.ts`) is the helper store's brain. It
  answers the ops the edge answers for a helper-capable chat: the `subagent`
  port (ancestors, tree, itemsOfKinds, openTask, saveSpec, saveProviderRef,
  mergeFork, start, markFailed, releaseStart, takeReport, message,
  queueAfterTurn, interrupt, stop, usageWindowsOpen), `helperStep` (steps count
  against the budget; `stop` sets `stopAtStep`), the peer inbox, and the
  helper's own `sessionMetadata` / `sessionAncestors`. So `agent`,
  `agent_send`, the admission limits (depth, live children, tree size,
  budget), the read-only rule for readers, the report wording and the wait
  are the cloud's own code, not a copy.
- The session asks the host first for those ops (`TurnBoxTurnSession.setLocalHelpers`)
  when its content stays here (standalone local-only turn, or a registered
  content-free turn); a chat the server holds goes to the edge as before.
  `api-turn.ts` offers the agent tools when `localHelpers()` says the app's
  store serves the turn.
- A helper's turn is a standalone local turn of its own chat (the same
  pipeline a local-only chat runs on: `TurnBoxTurnSession.standalone`,
  `runDeviceTurn`), started by the runner (`local-helper-runner.ts`) on the
  lead's route and model or the ones chosen for it. A reader shares the lead's
  checkout (on the Claude route without the file editing tools); a writer gets
  its own worktree (`forkWriterWorkspace`, as for a server-held lead).
- A report is filed with the turn's end (`reportAtFinalize`) and reaches the
  lead as a message: read from the peer inbox at the lead's next step (harness
  route), or, when the lead is at rest or ends its turn, the runner starts the
  lead's next turn with it through the same local queue a typed message uses.
  A report taken by a `wait` is not delivered again.
- Stop: the window's Stop on a chat stops its helpers (`stopTree`), and a turn
  stopped from anywhere does the same at its end; nothing a stopped helper
  reports wakes the lead.
- At launch a helper whose turn was running is marked interrupted (the turn
  itself gets the chat store's usual interrupted notice). Nothing restarts it;
  a message from its lead (agent_send) starts its next turn, as for any
  finished helper.
- A helper may wake itself (`wake_me`, on both routes): at a time, or when a
  command it started ends. A turn that ends while it still waits files no
  report: the helper rests as `waiting` with what it waits for, its worktree
  is kept, and its lead gets one report when nothing is left to wait for. A
  lead that asked with `wait` is told at once that it waits. Its wakes count
  as its chat's (`CHAT_WAKE_LIMITS`), show in the chat's waiting line with
  Cancel, and end with a stop, a failure or its report. When every wait ended
  without waking it (cancelled, a lost command), it is told to finish
  (`releaseStranded`). Checkers, their workers and sidekicks are not offered
  it, nor is a helper whose chat the server holds. Rule and code:
  `src/domain/helper-wait.ts`, `local-helper-waits.ts`; the cloud's half is
  `src/server/services/helper-waits.ts`.
- The server sees nothing of a helper: no row, no event, no usage. A
  content-free lead is the only record it has.

**What cannot be equal to the cloud, and why.**

- A report that arrives while the app is closed is gone with the helper: the
  helper is interrupted and the lead is not told by itself (the cloud's queue
  survives because a server does).
- A report wakes a lead on the Claude route as a new turn whose first message
  is the report text (shown as a message of the chat); the cloud shows an
  agent message. The harness route reads it mid-turn as the cloud does.
- No role models, no failover to another account, no cloud models: a helper
  runs on this computer's own logins.
- Helpers do not count in the account's usage windows (nothing is metered
  on the server for a chat that stays here).
- A helper that needs this computer to stay awake dies with it: it is
  interrupted, never resumed by itself.
