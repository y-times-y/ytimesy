# Claude Code in a local chat vs the cloud

A Claude Code chat runs the same way in both places: Claude Code's own agent
loop does the work, ytimesy's tools are served to it over MCP as
`mcp__ytimesy__*`, and Claude Code's own tools that ytimesy replaces are
switched off. This page lists every piece of the two turns, side by side, what
is the same, and what cannot be on a computer and why. A drift test
(`src/server/jobs/local-claude-config.test.ts`) fails when the shared pieces
stop matching, apart from the exceptions listed here. Written 2026-12-08.

Where the code lives: the cloud turn is `src/server/services/claude-code-turn.ts`
and `claude-code-runner.ts` (`systemPrompt`, `launchRun`), its constants are in
`src/domain/claude-runner.ts` and `guest-cli-pin.ts`; the local turn is
`src/server/jobs/device-claude-code.ts`; the shared pieces are
`src/domain/claude-code-parity.ts` and `claude-code-version.ts`, and the local
launch config is `src/server/jobs/local-claude-config.ts`.

## The table

| Piece | Cloud | Local (user's own `claude`) | Same? | Decision |
|---|---|---|---|---|
| What runs Claude Code | The Agent SDK's runner script on a VM or runner box, with a pinned SDK (`guest-cli-pin.ts`, 0.3.358, which bundles Claude Code 2.1.358) | The user's installed `claude`, started with `-p --output-format stream-json` | No | Cannot pin a computer's CLI. Recorded as a tested version (below) and noted once when outside it. |
| Claude Code version | Pinned | Whatever is installed | No | `CLAUDE_CODE_PINNED_VERSION` (2.1.358); the CLI's `--version` is read beside each turn (cached ten minutes); one plain line in the chat, once per version, and in Settings, when older than the first build that knows every listed model (2.1.354), or on a later minor line. Never blocks. |
| Login | A per-turn grant through the edge proxy | The CLI's own login on the computer; ytimesy never sees it | No | By design (the computer's own plan). |
| `--model`, `--resume` | Yes | Yes | Same | |
| Effort | The picker's level, as `effort` | `--effort <level>` from the picker's level (new) | Same | Added: it was not passed before. |
| Permission mode | The run's own tools are the MCP ones; no permission prompts | `--permission-mode bypassPermissions`, in the chat's own worktree | Equivalent | Kept. The worktree and the git guard (pushes to the default branch wait for the user) bound it. |
| Workspace | The chat's remote machine; every file and shell call goes through ytimesy's MCP tools | The chat's worktree on the computer | No | Exception, below. |
| ytimesy tools served over MCP | The chat's tool set: workspace tools, `run_code`, `update_plan`, `agent`, `agent_send`, `ask_user`, `request_project_secret`, browser, canvas, memory, the project's own MCP servers | `browser_*`, `canvas`, memory tools, `ask_user` (new) | Partly | `ask_user` made equal. The rest: see the exceptions. |
| `ask_user` (the question card) | Served; its tool result shows the card; the prompt says to end the turn | Served on the same loopback server; same tool (`askUserTools`), same card; same prompt wording | Same | Done. Claude Code's own `AskUserQuestion` is off in both. |
| Built-in tools switched off | `CLAUDE_RUNNER_DISALLOWED_TOOLS` (file and shell, delegation, `AskUserQuestion`, orchestration and scheduling, Anthropic account services) | `--disallowedTools` from the same groups: `AskUserQuestion` (because `ask_user` replaces it), `Workflow`, `ListAgents`, `SendMessage`, `Cron*`, `ScheduleWakeup`, `RemoteTrigger`, `EnterWorktree`, `ExitWorktree`, `PushNotification`, `DesignSync`, `ClaudeDesign` | Same, minus two groups | Exceptions: file and shell tools and the Task tool stay on, below. |
| System prompt: the tools line | `ytimesyToolsPrompt` (agent, request_project_secret, ask_user) | The same builder, naming only the tools served here (`ask_user`, `move_to_cloud`) | Same function | Done; the drift test pins the cloud line byte for byte. |
| System prompt: canvas and artifacts | `canvasInstructions`, `artifactInstructions` | The same two functions | Same | |
| System prompt: delegation rules | `claudeCodeDelegation` (only when `agent` is served) | Not written | No | Follows the agent tools; see below. |
| System prompt: pull request, workspace commands, secrets line | `PULL_REQUEST_INSTRUCTIONS`, the pull request note, `claudeWorkspaceCommandsPrompt`, the secrets line | Not written | No | Cloud only: the platform opens the pull request on its own machine, and the commands prompt describes its tracked-job lifecycle. A computer has none of these. |
| System prompt: memory and visual checks | Memory has its own cloud path | `localMemoryInstructions` and the notes index; `localVisualQaInstructions` for the browser | No | Local only, by design. |
| Y² | Only ytimesy's MCP tools, every built-in off, `--system-prompt` of its own | Same (`device-claude-y-squared.ts` uses the same disallowed constant, `--tools ""`, `--strict-mcp-config`) | Same | Unchanged. |
| The person's own Claude settings (global CLAUDE.md, hooks, MCP servers, permissions) | None: a fresh machine | Loaded by default | No | Decision below. |
| Repository files (CLAUDE.md, `.claude/`) | In the cloned repository | In the worktree | Same | Keep working. |

## Exceptions, and why

1. **Its own `Bash` stays on.** Both places work on files with bash and
   `view_image` alone (since 2026-12-26; ten edit tasks x3 with Opus 5.6 on
   Claude Code: 30 of 30 with and without the file tools, 8% fewer input tokens
   without). The cloud's bash is ytimesy's, because its files are on a remote
   machine; a computer's files are right here, so Claude Code's own is the direct
   way. `Read`, `Write`, `Edit`, `Glob` and `Grep` stay on in three cases: the
   settings that load have a hook, deny or ask rule about them that Bash would
   not trigger (`claude-file-tool-rules.ts`), the computer runs Windows, where
   the CLI may have no Bash, or `view_image` could not be served.
2. **The Task (delegation) tools go only when ytimesy's are served.**
   `agent`, `agent_send` and `agent_models` are served for a chat the server
   holds and for one whose content stays on the computer
   ([local-helpers.md](local-helpers.md)). When the chat's helper store cannot
   be read, or the chat works in its folder in place, none is served and
   Claude's own Task tool stays, so a chat is never left with neither.
3. **`request_project_secret`, `update_plan`, `run_code`** are not served.
   Project secrets are a cloud concept (a local chat's secrets are the
   computer's own environment); Claude Code's own todo list becomes the plan card
   already (`TodoWrite`); `run_code` batches calls to ytimesy's workspace tools,
   which a computer does not use.
   Also not served, though our own agent has them on a computer:
   `save_project_secret`, `describe_secret` and `goal`. A gap, not a decision
   (listed 2026-12-22). `read_thread` and `message_thread` are served since
   2026-12-26; for a chat this computer keeps, the app answers them from its own
   store and queue (`store-chats/thread-peers.ts`).
   Only a computer serves `stop_command`: a command an earlier turn left running
   lives in that turn's CLI, which a later turn cannot reach. The app says which
   commands run (`openCommands`), and ends them when it is gone, however it went
   (`leftover-guard.ts`; on Windows at the next launch).

4. **Version.** A computer's CLI cannot be pinned (see the table).
5. **Account services** (`PushNotification`, `DesignSync`, `ClaudeDesign`) are
   off in both, for parity. They would run on the person's own login here; this
   can be reopened.

## The person's own Claude settings: the decision

Recommendation, implemented as the default: **load them**. It is the person's own
Claude Code on their own computer; their global instructions, hooks and MCP
servers are part of why they chose it. What ytimesy needs does not depend on
those settings: the disallowed list is passed on the command line and wins over
their permission settings, ytimesy's tools arrive over `--mcp-config`, and their
own MCP servers only add tools. The cloud has none only because its machine is
fresh.

The setting: `YTIMESY_CLAUDE_USER_SETTINGS=0` (also `off`, `false`, `no`) loads
only the repository's settings (`--setting-sources project,local`), the nearest
thing to the cloud. There is no toggle in the app yet; the variable is read from
the app's environment.

## The tested Claude Code version

`CLAUDE_CODE_PINNED_VERSION` (`src/domain/claude-code-version.ts`) is
`2.1.<the cloud SDK's patch>`, so it moves with the cloud's pin (a test keeps
them in step). Proved with a real login on a computer: 2.1.321. A one-line note
shows when the installed CLI is older than 2.1.354, the first build that knows
every listed model, or on a later minor line (for example 2.3.x);
newer patches of 2.1 say nothing. It appears once per version in the chat's next
turn (remembered in `~/.ytimesy/claude-version-note.json`) and always in
Settings › This computer. Raise the line only after a real-login proof on the
newer version.

## What was proved with a real login (2026-12-08)

The app started the user's `claude` 2.1.321 through a recording wrapper (it logs
each command line and tees the CLI's stream), flag off, hidden app, throwaway
stack: `scripts/ademark/real-claude-proof.ts` steps `parity`, `askuser`, `stop`,
`stopthen`, `browser`, `version`, `usersettings`.

- The command line carried `--disallowedTools` with the orchestration and
  scheduling tools and `AskUserQuestion`, `--mcp-config`, `--effort medium`, and
  the appended line `ytimesy adds tools as mcp__ytimesy__*: "ask_user" asks the
  user a question (end your turn after asking). ...`. No `--setting-sources`
  (the default).
- The CLI's own init tool list (52 tools) held `mcp__ytimesy__ask_user`, the
  browser, canvas and memory tools; held `Bash`, `Read`, `Write`, `Edit` and
  `Task` (the documented exceptions); and held none of the switched-off ones.
- A real turn asked a question through `ask_user`: the page showed the card
  with Red and Blue and the turn ended.
- Stop ended a real `sleep 90` turn in under a second; the next message was
  answered `ok3` with no new `sleep` process; the browser tool opened a page and
  reported its title.
- With a stub CLI reporting 2.0.50 (no real turn): the chat showed the one-time
  version line, once across two messages. With `YTIMESY_CLAUDE_USER_SETTINGS=0`
  the command line carried `--setting-sources project,local`.

Not proved: delegation through ytimesy's agent tools (not built, above), the
Y² through a real turn (unchanged), the Settings row's version line in a running
page (its text comes from the same tested function), flag on, Windows and Linux.
