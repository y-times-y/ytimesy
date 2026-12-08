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

| Chat | Harness route (Codex plan, keys) | Claude Code route |
|---|---|---|
| Server holds the chat (the flag off, the owner's mode today) | Works: `device-turn-ports.ts` gives the turn the edge's helper port plus the computer's own deps | **New:** `local-delegation.ts` serves `mcp__ytimesy__agent` and `agent_send` on the turn's loopback MCP server, then Claude's own Task tool is switched off (the same line the cloud has) |
| Content stays on the computer (local-only) | Off: `api-turn.ts` (`contentStaysHere`) offers no agent tools | Off: nothing is served and Claude keeps its own Task tool, so it is never left with no delegation |

The deps a computer needs are one function, `deviceSubagentToolDeps`
(`device-subagent-deps.ts`), used by both routes, so a helper starts the same
way whichever route the lead runs on. Helpers run on their lead's route and
model (`routes: []`, `modelChoices` from this computer's own models).

## How the Claude Code route gets the tools

1. The turn asks the edge for its chat's tree (`subagent` port, `tree`): that
   is the parent record the tools need. If the edge will not name it, no
   delegation is served this turn.
2. `subagentTools` is built with the computer's machines, the chat's worktree
   as the workspace, the turn's abort signal and the shared deps. Only `agent`
   and `agent_send` are served, both or neither.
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
- **Writers on the Claude route** file a text report only: the patch export a
  harness-route writer makes (`reportBeforeFinalize`) is not done there. A
  writer started from a Claude chat reports in words; its files stay in its own
  worktree.

## Not built: helpers in local-only mode

A chat that keeps its content on the computer has no helper store: the edge
serves no helper port for it (`device-content-ports.ts`), and the cloud's
tools read and write `agent_session` rows (a tree, parent ids, task specs,
queued messages). Giving it helpers needs helper chats in the app's own
store: a chat with a parent id and role, hidden from the main list and shown
in the agent panel, run by the same local turn pipeline (a writer in its own
worktree, a reader read-only), reports returned as messages, the cloud's
limits (depth, concurrency, per-turn budgets), Stop cascading, an interrupted
helper marked at launch. That is a rewrite of the tool layer over a different
store, not a switch, and it is **not done**. Until it is, a local-only chat
delegates with Claude's own Task tool (Claude route) or not at all (harness
route).
