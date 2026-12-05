# ACP (Agent Client Protocol) and Google Antigravity as a local provider

Date: 2026-12-04. Code read at `c954abc7` (desktop-try). Sources are primary where marked; "Inference" marks my reasoning, not a fact from a source.

## Answers in brief

1. **The "JetBrains JSON-RPC thing" is ACP**, the Agent Client Protocol: JSON-RPC 2.0 over stdio between an editor (client) and a coding-agent process. Apache-2.0, governed jointly by Zed and JetBrains, protocol version 1 stable, TypeScript SDK 2.x on npm.
2. **Antigravity speaks ACP natively.** Google documents `agy acp`, and its FAQ names "wrapping it with a third-party UI (for example, via Agent Client Protocol)" as permitted. That is the sanctioned way to drive it on a Google subscription.
3. **Grok Build also speaks ACP natively** (`grok agent stdio`). Claude Code and Codex go through adapters (`claude-agent-acp`, `codex-acp`). Gemini CLI has `--acp` but Google stopped serving subscription users with it on 2026-06-18.
4. **Recommendation:** build one ACP client route, Antigravity first, behind a spike. Keep Claude Code and Codex on their existing routes. Details at the end.

## 1. What ACP is

Facts:

- A standard for communication between code editors and coding agents, modelled on LSP. Local agents run as child processes and talk JSON-RPC over stdio. Remote (HTTP/WebSocket) transport is still an RFD, not stable. [Introduction](https://agentclientprotocol.com/overview/introduction)
- Repo: [agentclientprotocol/agent-client-protocol](https://github.com/agentclientprotocol/agent-client-protocol), Apache-2.0, about 4.8k stars. Current stable protocol version is `1`. [README](https://github.com/agentclientprotocol/agent-client-protocol)
- Origin and governance: JetBrains and Zed agreed to co-develop it rather than ship competing protocols ([The Register, 2025-10-07](https://www.theregister.com/2025/10/07/jetbrains_acp_vs_code/), [JetBrains blog](https://blog.jetbrains.com/ai/2025/10/jetbrains-zed-open-interoperability-for-ai-coding-agents-in-your-ide/)). Interim joint governance by Zed and JetBrains, aiming for an independent foundation; lead maintainers Ben Brandt (Zed) and Sergey Ignatov (JetBrains). [llms-full.txt](https://agentclientprotocol.com/llms-full.txt)
- ACP Registry went live 2026-01-28, a curated list of agents that work in JetBrains IDEs and Zed. [Zed](https://zed.dev/blog/acp-registry), [JetBrains](https://blog.jetbrains.com/ai/2026/01/acp-agent-registry/)
- SDKs (all official): TypeScript `@agentclientprotocol/sdk` (npm shows 2.12.1, Apache-2.0, checked with `npm view`), Rust `agent-client-protocol`, Python, Java, Kotlin. Rust and TypeScript SDKs reached 1.0.0 in June 2026. [README](https://github.com/agentclientprotocol/agent-client-protocol), [llms-full.txt](https://agentclientprotocol.com/llms-full.txt)
- Maturity: v1 is stable and many shipping products implement it. ACP v2 is in Preview (published 2026-11-20), not stable; v1 stays supported with version negotiation. Remote transport and prompt steering/queueing are still RFD. [llms-full.txt](https://agentclientprotocol.com/llms-full.txt)

What the protocol covers ([protocol overview](https://agentclientprotocol.com/protocol/overview), [session setup](https://agentclientprotocol.com/protocol/session-setup), [config options](https://agentclientprotocol.com/protocol/session-config-options)):

| Area | What exists |
|---|---|
| Handshake and auth | `initialize` (versions, capabilities), `authenticate` (agent-handled methods; terminal-based login via launch and reconnect), optional `logout` |
| Sessions | `session/new` (`cwd`, `mcpServers`, optional `additionalDirectories`, optional client `systemPrompt` append/override), `session/load` (agent replays history as updates), `session/resume` (no replay, stable 2026-04-22), `session/list`, `session/close`, `session/delete` |
| Prompting | `session/prompt`, `session/cancel`; `session/update` streams message chunks, tool calls, plans, command updates, notices, compaction, subagent sessions |
| Permissions | Agent calls client `session/request_permission` for tool calls. Baseline. |
| Client-side tools | `fs/read_text_file`, `fs/write_text_file`, `terminal/*` (create, output, wait_for_exit, kill, release), all capability-gated; `elicitation/create` for questions |
| MCP | Client passes `mcpServers` in `session/new`/`load`/`resume`. stdio mandatory for every agent; http and sse only if the agent advertises it |
| Model, mode, thinking | Session config options with categories `mode`, `model`, `thought_level`, set by `session/set_config_option`. Agent can change options itself (for example on rate-limit fallback). Old `modes` are being phased out |
| Usage | `usage_update` (context used, optional cumulative cost with currency) stabilised 2026-06-05. Per-turn token usage is still a Draft RFD. [announcement](https://agentclientprotocol.com/announcements/session-usage-stabilized), [end-turn RFD](https://agentclientprotocol.com/rfds/end-turn-token-usage) |

Agents (from the [agents page](https://agentclientprotocol.com/overview/agents); "native" vs "adapter" is my reading of the listed launch command):

- Adapters: Claude (`claude-agent-acp`, Apache-2.0, wraps the official Claude Agent SDK, [repo](https://github.com/agentclientprotocol/claude-agent-acp)), Codex (`codex-acp`; the zed-industries repo is archived, development moved to `agentclientprotocol/codex-acp`, [old repo](https://github.com/zed-industries/codex-acp)), Pi, Bub, others.
- Native: Gemini CLI (`gemini --acp`), Grok Build (`grok agent stdio`), GitHub Copilot CLI (`copilot --acp --stdio`, public preview), Junie, Kimi, Kiro, OpenCode, Qoder, Mistral Vibe, OpenHands, Augment (`auggie --acp`), Cursor (listed with a guide), Goose (docs describe it as an ACP client), Qwen Code and others.
- Antigravity (`agy acp`) is documented by Google, not yet confirmed by me on the registry's agents page (the page fetch did not list it). [Antigravity ACP docs](https://antigravity.google/docs/ide/extensions/acp/)

## 2. Antigravity, concretely

Facts, all from Google's docs unless stated:

- **Drive it with `agy acp`.** JSON-RPC over stdio, ACP protocol version 1, identifies as "Antigravity ACP Server". Flags: `--add-dir`, `--agent`, `--sandbox`, `--dangerously-skip-permissions`, `--process-per-session` ("required for HTTP MCP servers that your editor configures"), `--ide-mcp-port`, `--login`, `--log-file`, `--disable-telemetry`. Logs go to `~/.gemini/antigravity-cli/log/acp-*.log`. [ACP docs](https://antigravity.google/docs/ide/extensions/acp/)
- **Capabilities documented:** streamed tool calls, edits as diffs, permission requests that pause the turn, slash commands, images and embedded resources, elicitation forms, steering (a prompt sent mid-turn steers that turn), cancel, and session load/resume/list/close. Resume does not replay history. Model and thinking level (`Low`..`Max`) are session options. Third-party models (Claude and others) are offered only in some clients (JetBrains, Android Studio, Zed, Xcode); "Gemini models are available in every client". Inference: a generic client may see only Gemini models. This is the biggest thing to test. [ACP docs](https://antigravity.google/docs/ide/extensions/acp/)
- **Programmatic alternatives:** `agy -p` headless mode is explicitly permitted, including called from another harness. A community project (`agy-agent-acp`) drives a language server over a local Connect API, and others rely on undocumented `--output-format=stream-json`; both are unofficial and breakable. [FAQ](https://antigravity.google/docs/faq/), [search results](https://github.com/jameslunardi/agy-agent-acp)
- **Install:** `curl -fsSL https://antigravity.google/cli/install.sh | bash` puts `agy` in `~/.local/bin/agy` (from search excerpt of the install docs; the install page now redirects to `/docs/install?tab=cli`). The CLI is the successor to Gemini CLI, announced 2026-05-19. [Google blog](https://developers.googleblog.com/en/an-important-update-transitioning-gemini-cli-to-antigravity-cli/)
- **Login on a Mac:** the CLI first looks in the OS keyring (Apple Keychain on macOS), and a valid token profile signs you in with no browser. Otherwise it opens Google OAuth; on SSH it prints a URL and takes a pasted code. `/logout` purges the keyring profile. Personal Google accounts work with Free, Pro or Ultra plans; Workspace alone does not include Antigravity plans. Alternatives: `GEMINI_API_KEY`, or ADC with `AGY_ADC_AUTH=true`. [Install and auth docs](https://antigravity.google/docs/install)
  - Settings live under `~/.gemini/antigravity-cli/settings.json` (per search excerpt). I could not confirm the Keychain item name or that no token sits in a file. Unlike `~/.codex/auth.json` and `~/.grok/auth.json` (our `detectLogins`), there is likely no file to check, so "is it signed in" needs asking `agy acp` (an `authenticate` call or the `Authentication required` error, code -32000).
- **ACP auth methods advertised:** `oauth-personal`, `oauth-business`, `gemini-api-key`, `agent-platform`, and `terminal-login` (only for clients that support ACP terminal auth). [ACP docs](https://antigravity.google/docs/ide/extensions/acp/)
- **Terms** (FAQ, quoted from the fetch, not the full legal text): allowed are running the unmodified harness through supported interfaces, ACP wrapping with a third-party UI, headless `agy -p`, and calling it as a tool or subagent from another harness. Not allowed: using Antigravity entitlements or credentials (such as OAuth tokens) directly inside third-party software, modifying or bypassing the runtime, using the harness "as a raw model proxy for an external agent loop", or sharing/pooling/reselling entitlements. Violations can suspend Antigravity access, with "no impact on your broader Google account". [FAQ](https://antigravity.google/docs/faq/)
  - Consequence for us: spawn the user's own unmodified `agy acp` on their own computer and never read its keychain token. That fits the current terms. **Using agy as a model backend under our own harness (our tools, our loop) is the "raw model proxy" the FAQ bars.** That is a real limit on the "keep our harness" ambition for this provider.
  - Uncertainty: reports on forums show earlier, stricter language (third-party tools and OAuth bans) and a user thread from about 15 days ago reading the terms more strictly. The FAQ is the newest primary text I found; get Google's wording reviewed before shipping. [forum thread](https://discuss.ai.google.dev/t/clarification-on-antigravity-tos-using-agy-as-orchestrator-and-running-interactive-agy-inside-a-terminal-multiplexer-e-g-orca-tmux/202874)
- **Not verified:** `agy` is not installed on this Mac (checked `which agy`; `~/.gemini` holds only history/settings, no antigravity-cli dir), so I ran nothing and confirmed nothing about real behaviour: no ACP handshake, no model list, no `mcpServers` support in practice, no usage reporting.

Gemini CLI: Google stopped serving Gemini CLI to Google AI Pro/Ultra and free individual users on 2026-06-18; it stays on API keys and enterprise licences. [Google blog](https://developers.googleblog.com/en/an-important-update-transitioning-gemini-cli-to-antigravity-cli/), [deprecation notice](https://developers.google.com/gemini-code-assist/docs/deprecations/code-assist-individuals). The installed `gemini` here is 0.40.1 and has no OAuth credential file. So Gemini CLI is not a subscription route any more; do not build for it. (The geminicli.com ACP page itself says Gemini CLI was replaced by Antigravity CLI on 2026-06-18.)

Grok Build: `grok agent stdio` runs it as an ACP agent. Scripted auth: client calls `authenticate` with `methodId` `xai.api_key` (when `XAI_API_KEY` set) or `cached_token`, `_meta: {headless: true}`; needs `grok login` first. Login is browser, `grok login --device-auth`, or key. Docs example sets client capabilities `terminal` and `fs`. SuperGrok and X Premium+ subscribers per xAI's pages (a news source said Heavy only during beta). [headless docs](https://docs.grok.com/build/cli/headless-scripting), [overview](https://docs.x.ai/build/overview), [Zed listing](https://zed.dev/acp/agent/grok-build). Our docs say the Grok CLI login "cannot be reused yet (an xAI key is needed)" (docs/local-execution.md); an ACP route would remove that limit, because the CLI holds its own login. I did not verify how `session/new` handles `mcpServers` or approvals in Grok.

## 3. Our code today

What each existing route does (read at `c954abc7`):

- **Routing** (`device-runner.ts`, `runDeviceTurn`): `provider === "claude-code"` hands the whole turn to `runClaudeCodeOnComputer`. Codex becomes a plan turn through our own harness with the user's ChatGPT token (`device-codex.ts`, refreshes and sends `Authorization: Bearer` itself). Everything else (Grok with a key, API keys) is our harness against an API.
- **Claude Code route** (`device-claude-code.ts`): spawns `claude -p --output-format stream-json --permission-mode bypassPermissions --model <id> [--resume <id>]` in the chat's worktree (`ensureChatWorktree`), prompt on stdin. Stream lines map to chat items through the shared `claudeCodeEffects`. Session id kept per chat in `~/.ytimesy/claude-sessions`. A Stop is polled every second and ends the process group. The built-in browser is offered as MCP tools on a per-turn loopback server (`startLocalBrowserMcp`, config file passed with `--mcp-config`). `localTurnCommit` commits the turn on the chat's branch with `portCommitAuthor`. A git guard (`localGitGuard`) holds pushes to the default branch for approval.
- **Y² on Claude Code** (`device-claude-y-squared.ts`): the same loopback MCP server (`startLoopbackMcp`) carries Y²'s tools, the CLI's own tools are disallowed, cwd is an empty folder.
- **Tokens**: the Claude Code route already finishes with `inputTokens: null, outputTokens: null`. So CLI routes already have no token accounting today; an ACP route would be no worse, and `usage_update` could improve it.
- **Logins** (`packages/desktop/src/local/logins.ts`): detection runs `<bin> --version` and checks a login file exists (`~/.codex/auth.json`, `~/.grok/auth.json`). It never reads a token until the user clicks "Use it".
- **Provider list** (`src/domain/local-route.ts`): `LOCAL_PROVIDERS` is a closed list; `local-sources.ts` and `local-sections.ts` have per-provider switch statements (name, source line, logo, plan or key, picker order). A new provider means edits in all of those.
- **Privacy** (docs/local-execution.md "Privacy and telemetry", "Metadata-only server for local chats"): for local-first chats, content stays on the computer; the server stores no messages or items (`content_home=device`).

## 4. How an ACP client fits

Shape (inference, from the code above and the protocol): one generic route `local/acp/<agent-id>/<model>` (or provider ids per agent that share one runner). The runner spawns the agent's ACP command in the chat's worktree, does `initialize`, `authenticate` if needed, `session/new` (or `resume`/`load` with the stored session id, kept like `claude-sessions`), sends `session/prompt`, and maps `session/update` to the same `applyApiProgress` events the Claude route emits. `session/cancel` replaces the process-group kill. The agent-specific part would be a small table: command and args, auth detection, install hint, label, logo. The existing loopback MCP is passed in `mcpServers`, but see the transport risk below.

What we would get:

- **Auth by the agent's own login:** no token handling in our code, matching the Claude Code route. This is also what Google's terms want for Antigravity.
- **Streaming and tool-call display:** `session/update` carries message chunks, tool calls with titles/kinds, diffs, plans. One mapper replaces a mapper per CLI format. Cost: mapping quality for the chat's item kinds (commands, edits, reads) depends on each agent's `kind` and content fidelity.
- **Permissions:** `session/request_permission` is a real approval round trip, which is better than `bypassPermissions`. It maps onto our approval model (pushes to default branch, secrets). Inference: auto-allow inside the worktree, route anything else to the existing approval UI. `terminal/*` and `fs/*` could even be served by us (our `localWorkspaceMachines`), which would keep command execution under our git guard and secret handling. Whether agents use client terminals when offered is agent-specific; test.
- **Our tools via MCP:** stdio MCP is mandatory for agents, so a stdio shim that talks to our loopback server works everywhere. Direct http to the loopback needs the agent to advertise `mcpCapabilities.http`; Antigravity says http MCP needs `--process-per-session`. Claude's adapter documents MCP-over-ACP too.
- **Model and thinking selection:** exposed through config options (`model`, `thought_level`), so the picker can be populated from the agent, not hard-coded.
- **Many providers from one runner:** Antigravity, Grok, Copilot CLI, Kimi, Kiro, OpenCode, etc., each a table row. Per-provider UI (picker group, logo, install and sign-in help) is still per-provider work.

What we would lose or have to rebuild:

- **Our harness:** the agent runs its own loop, tools and prompts. No benchmark control, no our-lean-tools parity, no Fusion or checker. Same as the Claude Code route today, but for Antigravity it is also a terms matter (no model-proxy use).
- **Model and reasoning control:** limited to what the agent lists. Antigravity's third-party models may not appear in a generic client.
- **Usage limits:** our usage windows need token counts. `usage_update` gives context size and optionally cumulative cost, not per-turn tokens (Draft RFD). Cursor's ACP is reported not to send usage at all. Plan-backed routes are already exempt from price, so likely fine, but verify what our limit check does with `null` tokens.
- **Privacy:** a local-first chat's content goes to whichever vendor's cloud the agent calls (Google for Antigravity). That is true of Claude Code and Codex routes too. New is that the agent can phone its vendor with telemetry (`--disable-telemetry` exists for agy); and the agent reads the whole worktree. Needs the same per-provider disclosure the picker gives for Claude Code. Our server stays content-free because the runner finalizes only state.
- **Commit attribution:** unchanged if we keep doing `localTurnCommit` after the turn. The agent must not run `git commit` with its own identity: serve `terminal` ourselves or set env, and check.
- **Subagents and Y²:** Y² works through MCP tools, so it can work if the agent honours `systemPrompt` or we put the instructions in the first prompt, and we can disable its own tools only if it offers a flag. Agent-internal subagents appear as ACP "subagent sessions" and we would show them flat. Our `helper` crew over ACP agents is not designed; keep out of scope.
- **Resume semantics:** `session/resume` vs `load` support differs per agent; agy supports both, "resuming doesn't replay history".
- **Process lifetime:** ACP agents are long-lived; our routes spawn per turn. Per-turn spawn with `resume` matches the current model and is simplest, but start-up cost per turn is unmeasured.
- **Spec churn:** v2 Preview. Pin v1 negotiation. Steering and queueing are RFD for the protocol, though agy documents steering as its own behaviour; do not rely on it.

Versus per-provider routes: a bespoke Antigravity route would have to parse `agy -p` output or the undocumented stream-json, or the local Connect API; all are unofficial and the community adapters warn they can break on CLI upgrades. Official `agy acp` is the supported surface. For Claude Code, the existing stream-json route should stay (it is shipped, tested and tied to our MCP and Y²); the adapter adds nothing there. For Codex, our own route uses the ChatGPT token directly through our harness; the codex ACP adapter would replace that with the agent's loop, a regression for benchmark control, so keep it.

## 5. Recommendation

Build one ACP client route, but start with a spike and ship Antigravity as the first row. Do not replace Claude Code or Codex routes.

**Spike first (small, offline-safe, nothing paid):** install `agy` (free, sign in with the user's own account), then with a scratch script using `@agentclientprotocol/sdk`:

1. `agy acp` initialize: capture agent capabilities (`mcpCapabilities`, `sessionCapabilities`, `loadSession`, auth methods).
2. Is the existing login detected without a prompt (keychain)? What does `authenticate` do when signed out (terminal-login needs our `terminal` auth capability)?
3. Which models does `session/new` return in `configOptions`; do Claude models show for a client that is not Zed or JetBrains? If not, the "many models" promise for Antigravity shrinks to Gemini.
4. Pass a stdio MCP server and an http loopback server: do tools show up and run? Does it need `--process-per-session`?
5. Offer `terminal` and `fs` capabilities: does it use them, or run its own shell?
6. Permission round trip: does `request_permission` fire in normal mode, what do the options look like?
7. Does `usage_update` or `PromptResponse.usage` arrive?
8. Cold start time per turn; resume with `session/resume`.
9. What it writes to disk and calls on the network (telemetry), for the privacy note.

Do the same quickly for `grok agent stdio` (needs a Grok login; free tier would do).

**Phases:**

1. Runner: generic ACP turn runner with per-agent table, Antigravity row. Reuse worktree, git guard, commit, Stop, browser MCP. Map updates to items. Approvals: auto-allow in the worktree, ask for the rest.
2. Picker and login UI: new provider id(s), install/sign-in hint, detection by asking the agent (no token reads), model list from `configOptions`.
3. Grok Build row (removes the "needs an xAI key" limit). Then optional rows (Copilot CLI, Kimi, Kiro, OpenCode) only on demand.
4. Later: Y² over ACP, usage from `usage_update`.

**Order of providers:** Antigravity, then Grok Build, then others on demand. Skip Gemini CLI (no subscription service since 2026-06-18). Keep Claude Code and Codex as they are.

**Risks:** (a) Google terms drift and the "raw model proxy" line; get a legal read and keep to unmodified `agy acp` with the user's own login. (b) Antigravity quality of the ACP server is new (Google's page has no limitations section). (c) Third-party models gated to some clients. (d) Per-agent quirks in mapping tool calls to our items (large test matrix; each row needs a recorded fixture, like `device-codex-fixtures.ts`). (e) Privacy copy per vendor. (f) v2 transition.

**Could not verify:** real `agy acp` behaviour, the Keychain item name, whether Antigravity is on the registry list, Grok ACP MCP and permission behaviour, exact current ToS text beyond the FAQ, any per-turn startup cost. No command that costs money was run, and no token was read.

## Spike checklist (phase 1, branch `acp-spike`, 2026-12-04)

Built: one generic ACP route `local/acp-<agent>/<model>` (providers `acp-antigravity` for `agy acp` and `acp-grok` for `grok agent stdio`), behind the existing local route machinery. Client on `@agentclientprotocol/sdk` 2.12.1 (installs cleanly; the lockfile got only its own entries). Files: `src/server/jobs/device-acp.ts` (runner), `acp-client.ts`, `acp-host-tools.ts` (fs and terminal inside the worktree), `acp-permissions.ts`, `acp-mcp-bridge.mjs` (stdio pipe to the loopback MCP), `src/domain/acp-stream.ts` (update mapper), `src/domain/acp-agents.ts` (the per-agent table). Fake agent: `src/server/jobs/fixtures/fake-acp-agent.mjs`. Real-app proof script: `scripts/ademark/e2e2/acp-fake.ts`.

Only the fake agent was run. No real `agy`, `grok`, Google or xAI service was started or called. `YTIMESY_ACP_*_BIN` pointed both at the fake, so the real grok on this Mac was never started.

| Item | Fake agent (unit tests and hidden Electron) | Needs real agy / grok |
|---|---|---|
| 1 initialize, capabilities, auth methods | verified (v1, fs, terminal, resume/load, mcp flags read) | what `agy` really advertises |
| 2 signed-in detection | verified: agent asks (`-32000`), only the table's silent method (`cached_token` for Grok) is tried, else the one-line "run `agy` / `grok login`" message; no token read | whether `agy` signs in silently from the Keychain; real auth method ids |
| 3 model list from config options | verified: `category: model` options, grouped or flat, set with `session/set_config_option`, shown in picker and Settings after "Check" | whether Claude models appear for a generic client |
| 4 MCP | built: stdio bridge to the loopback browser MCP, passed in `session/new`; fake received it | that `agy`/`grok` start it and call the tools; need for `--process-per-session` |
| 5 client fs and terminal | verified: writes and commands served inside the worktree only, outside refused, commands through the git-guarded shell | whether real agents use client terminals or run their own shell |
| 6 permissions | verified: allow once inside the worktree, reject outside, never "always"; refusals shown as a notice | real option sets and when `request_permission` fires |
| 7 usage | not mapped on purpose: no token counts shown (`usage_update` ignored) | whether `usage_update` or per-turn usage arrives |
| 8 cold start, resume | resume and load paths verified with the fake (history replay dropped; fallback to a new session with history); startup cost not measured | real per-turn start time, `session/resume` behaviour |
| 9 disk and network | not applicable to the fake | what `agy`/`grok` write and call (telemetry; `--disable-telemetry` not set) |

Other results: Stop sends `session/cancel`, the prompt answers `cancelled`, an agent that ignores it is ended after 5 s; a crash mid-turn, a silent agent (idle limit 15 min) and a missing program each fail the turn with one short line; the agent runs with an allow-listed environment (no app keys) and the git guard; the turn is committed on the chat's branch as the user with the bot as committer and the trailer once; entry JS stayed at 91.2 KB gzip (limit 92.8).

Known gaps: terminal output arrives when a command ends, not while it runs; an agent that runs `git commit` itself commits with its own identity (same as the Claude Code route); no interactive approval card, refused work is simply refused; Y² and the helper crew are not on this route; Windows `.cmd` shims for agents are not handled; the model list is read only on the person's "Check", never at launch.
