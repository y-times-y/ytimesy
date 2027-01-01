# Local chats: the ytimesy harness on the user's computer

Status: design, 2026-11-21. Decisions by the owner (2026-11-21):

| Question | Decision |
|---|---|
| Where local chats live | **Same account.** Same web app, sidebar and history as cloud chats; the harness and its tools run on the user's computer. |
| How local chats reach models | **Local logins only.** API keys, ChatGPT (Codex) and Claude Code logins on the user's computer. No model traffic goes through ytimesy's cloud. |
| Where a local chat changes code | **A git worktree per chat**, on its own `ytimesy/…` branch. The user's checkout is never touched. |

## Shape: the desktop app is the user's own turn runner box

The cloud already runs turns outside its Durable Objects on *turn runner
boxes* ([turn-runner-boxes.md](turn-runner-boxes.md)): a box claims a queued
turn through the edge, receives a signed per-turn grant, runs the real
`runApiTurn` with `boxTurnPorts`, and saves progress, checkpoints and the
result through the edge's lease-checked endpoints. The chat's Durable Object
stays the coordinator and the live viewers' hub, so the chat looks the same
in every browser.

A local chat is a turn routed to **one user's device** instead of a fleet box:

```mermaid
sequenceDiagram
  participant Web as Web app (any browser)
  participant Edge as Edge (Worker + chat DO)
  participant Desk as Desktop app (user's computer)
  participant Model as Model provider (user's own login)
  Web->>Edge: send message in a local chat
  Edge->>Edge: queue turn, executor = device, device id
  Desk->>Edge: POST /box/v1/device/claim (device identity)
  Edge-->>Desk: turn identity + per-turn grant
  loop each step
    Desk->>Model: model request with the local key/login
    Desk->>Desk: tools in the chat's git worktree
    Desk->>Edge: progress (socket), checkpoint
  end
  Desk->>Edge: finalize
  Edge-->>Web: live updates, as for any chat
```

Because the device only ever connects **out** to the edge, the user can send
to a local chat from ytimesy.com on any browser or phone, and it runs on that
computer. No inbound port, VPN or Tailscale is needed. (Tailscale could later
reach the computer's localhost previews or terminal from elsewhere; the same
outbound socket can carry those, so it is not planned.)

## Pieces

**Device identity.** The signed-in desktop app asks the web server (the
user's session cookie) to pair. It gets a device identity
`ytdi1.<{u,d,e,n}>.<sig>`: user, device, expiry, nonce, signed with the edge's
box key (`turn-box-grant.ts`). It is scoped to one user's turns on one device,
lasts 30 days, is renewed while the app runs, and is revocable
(`local_device.revoked_at`). It is kept in the OS keychain (Electron
`safeStorage`).

**Automatic pairing.** In the desktop app a computer is always paired: there
is no "turn on" step. Once the person is signed in and the account has local
chats on, the signed-in page (`ThisComputer`, mounted in the root; renders
nothing, runs after mount) pairs the app by itself, silently (no dialog), on
first run, after an identity that expired, and for a different account, and
renews the identity (7 days before it ends) while the app runs
(`src/domain/auto-pair.ts`). The app still pairs only with ytimesy's own edge
origin (`allowEdge`); the native confirm remains only for a pairing that would
REPLACE another computer's identity in the app. After an unpair that was not
the person's choice (the edge stopped accepting the identity, the stale
check), the app keeps the computer's id (`lastDeviceId`), and the page renews
that same computer instead of adding another; only when the server does not
know it (reset database, another account) is a new one paired. A failed
attempt (offline, server error) adds nothing and retries after a minute.

**The same computer pairs once.** Two things used to add a second computer
(and with it a second computer Super agent per project):
an app paired before `lastDeviceId` existed (2026-12-02) has none, so when its
identity stopped verifying (the development runner's signing keys changed: a
git merge had replaced the checkout's `.ytimesy` folder, which held them) it
paired a NEW computer; and *Turn on* after *Turn off* always paired a new one.
Now (1) the app keeps a random install key of its own (`computerKey` in
`local-chats.json`: random, never derived from the machine; kept through
unpairing and turning off) and sends it when it pairs and renews; the server
reuses the active computer that holds that key (`local_device.computer_key`,
unique per account among active computers; migration
`20261209000000_local_device_computer_key.sql`, additive, a database without it
pairs as before), and a computer paired before the key existed binds it at its
next start (one renewal); a computer the owner removed is never matched; (2)
*Turn on* renews the last computer when the server still has it and pairs a new
one only when it was removed or is unknown; (3) the development runner keeps
its signing keys in `~/.ytimesy-dev/desktop-dev-keys.json` (override
`YTIMESY_DEV_KEY_FILE`; keys an earlier run left in the checkout move there
once). Proof: `scripts/ademark/repair-computer-proof.ts` (same profile restarts
as one computer; identity lost with the key kept comes back as the same
computer; the control without the key reproduces the second row).

Removing a computer in Settings only marks it removed; the sidebar no longer
lists the Super agent of a removed computer (`NOT_REMOVED_COMPUTER_Y_SQUARED_SQL`),
its chats stay in the database for the record. Duplicates that already exist
are merged by hand with `scripts/merge-duplicate-computers.ts` (list, dry run
by default, `--apply` to do it; nothing is deleted, an empty duplicate Super
agent is archived, two Super agents that both hold history stop the merge).

What stays off: **Turn off** (Settings > This computer > Advanced) calls
`local.turnOff()`, which unpairs and remembers the choice (`turnedOff` in
`local-chats.json`); nothing pairs it again until the person presses *Turn on*
in Settings. A computer the owner **removed** (`revoked_at`, from Settings or
the web) is never paired again silently: `renewLocalDevice` answers
`COMPUTER_TURNED_OFF`, the page calls `turnOff` with the note, and Settings
shows it with *Turn on*. Signing out clears nothing server-side beyond what it
did before.

**Remote starts.** Pairing no longer lets the person's OTHER devices start
chats on this computer. `local_device.remote_starts` (default false; migration
`20261202130000_local_device_remote_starts.sql`) is the setting "Let my other
devices start chats here" in Settings > This computer. Off: only the desktop
app on that same computer starts NEW chats there (your other devices can still
send follow-up messages into chats that already live on it, see *Existing
chats* below); the composer's *Where it runs*
lists that computer disabled ("Remote off", with a tooltip) in any other client.
Enforced on the server (`src/domain/remote-starts.ts`):

- *Proof of origin.* The desktop app's main process adds its device identity
  to the app's own requests (`x-ytimesy-device`, `session.webRequest` in
  `host.ts`; the page cannot read it). `src/server.ts` records the header per
  request (`withWebRequestDevice`); `callerDeviceId` verifies it (signature,
  expiry, same user) and names the computer. A browser, a phone, another
  computer's app, or an older app (no header) is not that computer.
- *What counts as remote* (refused with one line, before any turn row exists):
  a web request whose verified device is not the target computer, at
  `enqueueApiTurn`'s gate (new turns, with the chat row locked), at new-chat
  placement (`assertLocalPlaceAllowed`), when moving a chat or the Super agent
  to a computer (`moveChatToComputer`, `moveYSquaredToComputer`), and when a
  message is queued into a running chat there (`assertRemoteStartForChat`).
- *What counts as local* (always allowed): a request carrying that computer's
  own identity; the cloud's own work with no web request behind it (a Super
  agent placed on the computer waking, a helper or side chat of a chat there,
  a helper's result waking its lead), because it can only continue a chat that
  already runs there and placing one is itself a checked request; and the
  delivery of a message the chat's queue already held (`withQueuedDelivery`;
  its arrival was checked). A cloud Super agent has no way to start or place a
  chat on a computer.
- *Existing chats* (owner decision 2026-12-03): with the setting off, the
  owner's other devices may still send follow-up messages into a chat that
  already lives on that computer. Strictly: the chat row already exists, is
  the user's, has `execution_place='device'` and `device_id` equal to that
  computer, is a top-level chat (no `parent_session_id`: not a fork, side chat
  or helper), is not a fork (a fork carries a `fork-origin` receipt row written
  with its chat; forking a chat on a computer from any other device is itself
  refused while the setting is off, in `planConversationFork`; no migration)
  and is not a Super agent (`chat_role` is not `y2`)
  (`isExistingChatOnDevice`, `remoteStartAllowed({existingChat})`). The row is
  read, with the chat locked, at `enqueueApiTurn`; `assertRemoteStartForChat`
  and `sendToLocalChat` (`starts-off` refusal) ask `chatIsExistingOnDevice`
  only when the setting would refuse. A send never creates a chat or changes
  its computer, folder or placement; a new chat, a move to the computer, a
  fork or side chat and a Y2 placed there stay refused (`assertLocalPlaceAllowed`,
  `moveChatToComputer`, `moveYSquaredToComputer`). Everything else about a
  remote turn is unchanged (owner-authenticated, signed, hub path, content stays
  on the computer, read approval). A revoked or other user's computer never
  matches, and a forged `x-ytimesy-device` only makes the caller "a browser".
- *Chats closed to other devices.* "Let my other devices use chats here" off
  (`local_device.remote_reads`) wins over all of the above, existing chats
  included: the same checks refuse the message, the new chat and the move, and
  `assertChatOpenToCaller` refuses Stop, Edit, Send now and Remove on a waiting
  message. That computer's own requests, the cloud's own work and the delivery
  of a message accepted earlier still pass (`chatsClosedToCaller`). At the gate
  the setting is read by the statement that locks the chat: no extra query.
- *Turning it on* is accepted only from the app on that same computer
  (`setRemoteStarts` checks the caller's identity), so a stolen web session
  cannot grant itself the right. Turning it off works from anywhere.
- The device claim route cannot tell a turn's origin (no column records it);
  refusing at enqueue is what holds.
- Existing paired computers get `false`: after the migration, chats started
  from the web or a phone on an already paired computer are refused until the
  person turns the setting on in the app on that computer.

**Chat placement.** `agent_session.execution_place` (`cloud` | `device`),
`device_id`, and the repository folder on that device. A new chat picks
*This computer* or *Cloud* in the composer (desktop only).

**Helpers.** A local chat's helper chats run on the same computer, on the
lead's own model and key (no cloud role models). A writer works in its own
worktree forked from the lead's (`local-dir:` workspace ids); a reader works
in the lead's worktree. The edge still opens, starts and records helpers
(`subagent` port), and counts a helper's steps and its budget
(`recordStep`, `descendantUsage`); a helper may read its lead's tree. A
computer's port calls end with its turn, so a helper's report (with its
patch and ref already in the lead's repository) is made before finalize and
sent with it; the edge files it and wakes the lead (`afterDeviceTurnSettled`,
which also releases a lead's held reports and starts the chat's next queued
message). A finished writer's work is brought into the chat's own checkout by the
runtime, as the cloud's Y thread does (`applyToLead` in `subagentReport`,
`TurnPorts.integrateHelperPatches`): its patch is applied (staged) to the
lead's worktree on this computer when the writer reports, so the lead
integrates nothing by hand. The report tells the lead so; a patch that does
not apply (the lead changed the same lines meanwhile) changes nothing and is
reported with the patch, ref and `git add -A && git apply -3 <patch>` to
resolve. The lead's turn commit (`localTurnCommit`) takes it onto the chat's
branch, also in a woken turn where the lead changed no file itself (a lead
that started helpers always commits; an empty commit is skipped), so the Diffs
panel shows it. The `agent` result says "running: not finished"; the lead is
woken by the report. When the person's latest message says not to delegate
("do not delegate", "no subagents", "do it yourself": `userForbidsDelegation`),
the agent tools are not offered that turn.

The cloud never acts on a `local-dir:` workspace: its machines
refuse one (deleting is a no-op), and the fork sweep skips them. The
computer cleans up instead (`local-helper-forks.ts`): a writer's worktree is
removed `HELPER_FORK_RELEASE_MINUTES` after its report reached the lead, while
no turn runs there. Its branch (`ytimesy/local-ytimesy-ag-…`, where the export
committed the writer's work) stays, so a writer resumed later gets its
worktree back as committed. The registry is `~/.ytimesy/helper-forks/`
(`YTIMESY_STATE_DIR`); a chat's own worktree is never removed.

**Choosing a helper's model.** With harness variant `subagentModel=on` (the
product; off for every eval and benchmark arm, whose tool text and schema stay
as they were: `subagent-tools-frozen.test.ts`) the `agent` tool of every lead,
and of helpers at levels 1 and 2, takes an optional `model` and `reasoning`,
and `agent_models` lists the choices (one line each: id, cost class, reasoning
levels). Either field works alone: `reasoning` without `model` runs the default
model at that level. An explicit choice overrides `roleModels` for that helper
only; omitting both changes nothing.

- **Place.** A lead on a computer chooses only from that computer's own models
  (the `deviceModels` port: the capabilities the computer reported, or, for a
  chat whose content stays there, the app's own answer in `local-only-ports.ts`).
  A cloud lead chooses from the person's cloud routes, the Claude plan's
  included, and never gets a `local/` model. The tool filters by the lead's own
  model even if a list says otherwise, and the enqueue gate
  (`localTurnExecutor`) refuses any other pairing.
- **Paid keys.** While "Ask before using a paid key" is on (the default, and
  what an unreadable setting counts as), choosing a model that bills an API key
  asks the person first with the `ask_user` card, and the turn ends there
  (`paid-model.ts`, `withheldPaidModels`). The server (the app, for a chat kept
  on the computer) writes that card and checks the yes itself: the person's own
  message, answering that card, naming that model. The yes covers that model in
  that chat, for the main agent and its helpers. The model the agent already
  runs on needs none. A helper cannot ask, so it is refused and told that the
  main agent can. With the setting off nothing is asked. A chat kept on the
  computer reads the setting with a heartbeat each time; offline it counts as
  on. A computer reports only that it has a Grok login, not whether it is a
  plan or a key, so the server counts it as a key; a chat kept on the computer
  knows which it is (`grokPlan`).
- **Refusals.** An unknown or unusable model, or a level the model lacks, is
  refused in one line with the reason, and nothing starts. The usage-window
  check and failover rules apply as for any helper.
- **What it runs at** is kept on the helper (`agent_budget.reasoning`), so a
  message that resumes it keeps the level, and its row, card and opened view
  show it.

Not offered: a checker's model and the persistent fusion writer's.

**An agent's own model.** `change_model` (`own-model.ts`) moves the agent that
calls it, main or helper, to another model or reasoning level from the same
list and under the same paid-key rule. It counts from the next turn, because
private reasoning and the prompt cache belong to a model and a turn's tools and
instructions are made for it. A main agent can pass `continue`: the turn ends
and a hidden message starts the next one on the new model; Stop removes that
message. At most three changes count per message of the person. The chat shows
one quiet line, the composer follows it, and what the person picks or sends
afterwards wins. A chat on a computer is decided in the app
(`local-own-model.ts`); one the server also holds there cannot start its next
turn by itself, so the change waits for the next message.

**Y² and local chats.** A project has two kinds of Super agent (Y²) and they
never move between places. The cloud Y² is a cloud chat on a cloud model: it
manages the project's cloud threads and sees a local chat (on a computer now,
or once ran a turn there) as title and state only, and a cloud thread cannot
read a local thread's reply (`localChatIds`, `metadataOnlyCrewNote`). A
computer Y² is one per paired computer that runs threads of the project: it
runs a local model on that computer, reads and manages only that computer's
threads in full, and starts and messages only threads on that computer, on
that computer's models, each in its own worktree (`y-squared-local.ts`,
`ySquaredPort`). It never sees, messages or starts a cloud thread. Its wakes
(a thread of that computer settling) are turns queued to that computer and
wait while it is off. Identity is unique per project and place
(`agent_session_one_cloud_y2`, `agent_session_one_computer_y2`); the sidebar
lists them by place (`projectYSquaredSet`): the desktop app's computer Y²
first, from the start; the cloud Y² once the project has a cloud thread; on
the web the cloud Y² first and a computer Y² only where the project has a
thread. Each has its own crew (the cloud one keyed by the project, a
computer's by its own chat). What is not done is in
[desktop-known-limitations.md](desktop-known-limitations.md).

**Y² on a Claude Code model.** A computer Y² may run on a `local/claude-code/...`
model: the user's own `claude` CLI runs the turn (`device-claude-code.ts`), and
for a Y² it is given Y²'s tools, not a repository. The runner reads whether the
chat is its project's Y² through the edge, then starts the same per-turn
loopback MCP server as the built-in browser (random token, loopback Host, a
private `--mcp-config` file), serving `ySquaredTools` with `onComputer` over the
box's `ySquared` port: the edge enforces the computer's rules from Y²'s own
row, as for an API-model Y². Y²'s instructions are the CLI's `--system-prompt`
with the tool names as `mcp__ytimesy__<name>`; the CLI's own tools are off and
it runs in an empty folder of its own (no worktree, commit or git guard). Wakes
are ordinary turns on this path and resume the CLI session.

**Routing.** When a local chat's turn is queued, `executor = 'device'`
(a new value, migration). Its model route is a revision `local:{provider}`,
with no `connection_id`: the credentials never reach ytimesy. The Durable
Object never claims device turns.

**Claim.** `POST /box/v1/device/claim` with the device identity: it claims
only a queued `device` turn of that user whose chat is on that device, and
returns the same turn identity and grant as a box claim. Every other endpoint
(renew, checkpoint, progress socket, history, finalize, cancel, ports) is the
box's, unchanged, because they are already scoped by the grant. A gate,
`YTIMESY_LOCAL_DEVICES` (user ids or `*`), turns this on independently of
`YTIMESY_BOX_TURN_USERS`.

**Model access.** `TurnPorts.modelAccess` (already how a box reaches the
model) is filled in by the desktop with the provider's own URL, the user's
key from the keychain and a local `fetch`. `loadConnection` answers from the
local route. Failover to the cloud's connections is off, as on a box.

**A used-up subscription.** The same turn goes on with the next subscription
signed in on this computer (Claude Code, the ChatGPT plan or the Grok plan), on
the closest model of the same class, with the reasoning level kept where that model has it
(`src/domain/plan-switch.ts`, `local-plan-switch.ts`). The turn is not settled
in between; the chat shows the line cloud chats show, the composer follows, and
what waits behind the turn moves along. Helpers do the same. It never moves
onto a paid API key, nor when "Switch automatically during outages" is off
(read with a heartbeat; offline it counts as on). Claude's own session is
dropped at a switch, since it misses what the other model did: a later Claude
turn starts from the chat's history. Only chats this computer keeps alone move.

**Logins.** API keys (Anthropic, OpenAI, Google, OpenRouter, xAI) are pasted
in Settings › This computer and kept in the keychain. Grok with an xAI key is
an OpenAI-compatible connection to `api.x.ai`, as in the cloud. The Grok plan is
signed in to from the model list or Settings (`grok-sign-in.ts`, the cloud's
device-code flow in `xai-device-flow.ts`) and kept as the `xai` entry. xAI ends a
sign-in nobody uses for weeks, so the app's main process renews it after three to
four days; it is the only place that renews, chats included, because each renewal
retires the token before it. Only a refusal by xAI signs out. The ChatGPT
plan (Codex) is signed in to from the app (`device-codex.ts`): the device-code
flow the cloud uses, the login kept in the keychain as the `codex` entry (a
page can never write it), refreshed by the runner and saved back. A Codex turn
runs as a plan turn with the Codex runtime a box uses; its model access is
this computer's login, and the model is chosen from the account's own catalog
(the picker lists it). Nothing of a key or a login reaches ytimesy.

**Workspace.** `LocalWorkspaceMachines` implements `WorkspaceMachines` over
a folder: `exec` runs the command in the user's shell (bash or zsh on macOS
and Linux, Git Bash on Windows), and file reads and writes go to disk. The
local `deferredApiTurnWorkspace` makes the chat's worktree on its first turn:
`git worktree add <repo>/../.ytimesy-worktrees/<name>-<chat> -b ytimesy/<slug>`.
VM-only features (the cloud Desktop, published previews, VM forks) say they
are cloud-only.

**A folder that is not a git repository.** The runner sets git up itself on
the first send (`setUpGit` in `device-workspace.ts`): `git init` and one first
commit of what `.gitignore` allows (never `node_modules` or `.git`), attributed
like every local commit (see "Commit attribution"; no config is written). The chat gets one notice naming only the folder's name. It refuses
the home folder, the file system root and folders the user did not pick, and
leaves a folder inside another repository to the "pick the top folder" error.
A large folder (over 2000 files, a file over 50 MB, or over 500 MB, counting
only what would be committed) is not committed silently: the turn fails with
one line, and sending the message `confirm git setup` proceeds. Nothing is
left behind by a refusal, so a re-send never loops.

**Windows.** Commands run in Git Bash (Git for Windows). The user's Python
(the `py` launcher or `python`) is put behind a `python3` wrapper; there is no
tmux, so the stand-in (`local-tmux-shim.ts`) runs each session through a small
relay that feeds it what `send-keys` appends to an input file, asks Windows
whether a session lives, and stops it with its whole process tree
(`taskkill /T`). The runner's Python helpers start the stand-in through Python
(`YTIMESY_TMUX_PY`). Checked on Windows by the desktop workflow
(`local-windows.test.ts`); the relay itself also runs on Linux in the device
tests (`YTIMESY_TMUX_RELAY=1`).

**Turn commit.** As in the cloud, each completed turn is committed on the
chat's branch, in the worktree. It is pushed only when the user asks, or when
the chat moves to the cloud.

**Commit attribution.** Every commit the runner makes on this computer (the
turn's commit, git setup's first commit, the work committed before a move to
the cloud) follows the cloud's rule (`src/domain/managed-git-bot.ts`, shared
with `managed-git-identity.ts`):

- *Author*: the user's connected GitHub identity when the server has one (the
  `deviceCommitAuthor` port: name and email only, never a token, device turns
  only), so GitHub counts the commit as their contribution; else the identity
  of this computer's own git (`GIT_AUTHOR_*`, then `user.name` and
  `user.email`); else the bot, `ytimesy-agent[bot]`.
- *Committer*: always the bot.
- *Trailer*: `Co-authored-by: ytimesy-agent[bot] <...>` is always in the
  message, once (a message that already has it is not given it twice).

It is all per command (`GIT_AUTHOR_*` and `GIT_COMMITTER_*` in that command's
environment, the trailer in the message). This is the user's own repository:
no hook is installed, no config (the repository's or the global one) is
written, and no earlier commit is rewritten. A commit made before this change
keeps the old fallback author.

**Move to the cloud.** Push the worktree's branch with the user's git, set
`execution_place = 'cloud'`. The next turn runs on a VM that checks out that
branch, with the same chat history.

## Phases

1. **API keys** (Anthropic, OpenAI, Google, OpenRouter) as local logins;
   device pairing and claim; routing; worktrees and local tools; the composer's
   *This computer* choice; move to the cloud. Verified end to end with the
   real `runApiTurn`, the real box routes over the fake edge
   (`turn-box-fake-edge.ts`), a real git worktree and a fake model server.
2. **Logins on the computer:** Grok (its plan or an xAI key) and the ChatGPT plan (signed
   in from the app) are done, as is Claude Code through the user's installed
   `claude` CLI and its own login (offered when the CLI is found,
   `device-claude-code.ts`). A Codex CLI login and a Grok CLI
   login (the Grok plan, `device-xai.ts`) are taken into use by themselves.
   Windows runs on Git Bash.

## In the app

- **Settings › This computer** (`src/features/local-devices/`) is one page:
  the computer (its name, status, the *Let my other devices start chats here*
  switch with a tooltip that it can run code here, and *Advanced* > *Turn off*,
  which is remembered; no pairing step: see Automatic pairing), *Models* (a key per provider, the ChatGPT plan, found logins
  with *Use it*), *Command line tools* (found CLIs, their versions and one-click updates:
  see Command line tools), *Projects* (*Add project folder…*: the folders chats may work
  in), *Your computers* (lists and removes paired computers; in a browser each
  shows whether remote starts are on, and can turn them off) and *What this
  computer needs* (Git, Git Bash, Claude Code). The identity lasts 30 days and
  is renewed while the app is open.
- **Composer, Where it runs**: a new chat has a chip beside the project and
  branch: *Cloud* (default) or a paired computer (name, online dot, *This
  computer* for the app you are in; an offline or not yet set up one is listed
  but disabled). Picking a computer lists that computer's models and the
  project folder chip; the cloud repository and branch pickers are not
  offered for a chat on a computer (`onComputer` in `project-context.tsx`), so
  the row is *Where it runs* and the folder. The send carries `localPlace` and
  wakes the runner. A local chat lists only its computer's models; a cloud
  chat only cloud ones. A chat on a computer shows a laptop icon in the sidebar
  ("Runs on a computer"). In the desktop app, a computer that is not ready shows
  one line (*This computer: set up*, or *add a key or sign in*) that opens
  Settings › This computer. Nothing shows when the server has local chats off
  (Settings says so) or, in a browser, when no computer is paired.
- **Another computer, from any browser**: the desktop runner reports what it
  offers with its heartbeat (`local_device.capabilities`: provider ids, a
  plan's model ids, allowed folders as name and path; never a key or login)
  and again at once when a key, folder or plan catalog changes. `localDevicesFn`
  returns it with `online` (seen within 60 s). A new chat's `localPlace` is
  accepted only for the user's own device that is online and offered that
  folder and that model (`assertLocalPlaceAllowed`); a computer that never
  reported (an older app) is trusted as before. A just-added folder or key can
  be refused for a few seconds until the heartbeat lands.
- **Where this chat runs**, above an open chat's composer: a two-option
  toggle, *This computer* and *Cloud* (`chat-place-toggle.tsx`, view in
  `src/domain/chat-place-toggle.ts`). The active place is marked; the other
  option moves the chat, and a disabled one says why in its tooltip (a turn
  runs, no GitHub repository, no computer online, "Add this project's folder
  on this computer", the chat is on another computer than this window).
  - *To the cloud*: the app pushes the chat's branch with the user's git,
    then the chat's next turn runs on a VM. Only from the app on the computer
    the chat runs on (the push is the user's git there).
  - *To a computer* (cloud chat): the target is one of the user's online
    computers with a folder whose GitHub remote is the chat's repository (each
    computer reports `repo` per folder with its heartbeat; several matches are
    picked from a short list). The server (`moveChatToDevice`) refuses while a
    turn runs or is queued, when the chat has no branch or its work is not
    pushed (the cloud machine's only copy would be lost), or when the computer
    is not the user's, offline, or has no matching folder. It then sets
    `execution_place='device'`, the device and folder, and withdraws training
    eligibility. The computer fetches the chat's branch (`git fetch origin
    <branch>`, the user's credentials) and makes the worktree on
    the cloud's own branch name at that commit (`ytimesy/local-<8>` only when
    that name is the default branch or already checked out in the user's
    folder; see "A chat's branch" below) (`adoptCloudBranch`): the desktop app
    right away when it is this computer (a failed fetch stops the move before
    anything changes), otherwise the computer's runner before the chat's first
    turn there (`agent_session.device_adopt_branch`, answered by
    `devicePlacement`, cleared by `deviceAdopted`). A worktree left by an
    earlier stay is fast-forwarded; one where both sides changed is refused.
    The cloud machine is left to pause and expire as for any idle chat; past
    cloud turns stay in the transcript.
- Key and folder changes reach the running runner in place; pairing and
  unpairing replace it, and a replaced runner finishes its turns first.

## Command line tools (Claude Code)

Settings > This computer > *Command line tools* shows Claude Code with its
version, one state (*Up to date*, *Update available*, *Not installed*) and at
most one button, a switch for its automatic updates, and whether the ChatGPT and
Grok plans are signed in. The Codex and Grok CLIs have no version, state or
button there: *ChatGPT and Grok threads run in ytimesy itself, so only Claude
Code needs updating.* Nothing about the tools is sent to ytimesy: it all happens
in the app's main process (`packages/desktop/src/local/cli-tools/`), behind the
same sender check as the other bridge calls (`ytimesyDesktop.local.cliTools`; the
app's own page only, never the built-in browser or another page). The page comes
from the web, so an older app meets the new one: it has no
`cliTools.setAutoUpdate`, so the switch is not there, and the Codex and Grok
states it still reports are ignored.

**What runs.**

- *Detection* (`detect.ts`): the app looks for the binary in the
  file the Claude Code route itself runs (`claudeCodeBinary`), PATH,
  `~/.claude/local`, `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`,
  the npm global prefix (from `NPM_CONFIG_PREFIX` or `~/.npmrc`, nothing is run
  to find it) and `/Applications/*.app/Contents/Resources/bin`. It runs
  `<tool> --version` with `execFile` (no shell, fixed arguments, a 5 second
  limit, a cleaned environment: places like `PATH` and `HOME`, never an API key
  or token) and reads how it was installed from the real path after symlinks:
  its own installer, npm global, Homebrew (cask or formula), inside another app,
  or unknown. On Windows only `.exe` files are run (an npm `.cmd` shim cannot be
  started without a shell).
- *Newest version* (`latest.ts`): `GET https://registry.npmjs.org/<package>/latest`
  for `@anthropic-ai/claude-code` only.
  The request has no account, cookie or body; it is kept for 6 hours in
  `cli-latest.json` in the app's data folder, retried at most every 15 minutes
  and never blocks the app or the picker. Offline, the last known version stays,
  or the state is *unknown* (no claim of an update).
- *Update* (`update.ts`): one click, then a native question that names the tool,
  both versions and the exact command (Cancel is the default; a page cannot click
  it). The page names only the tool; the command is an allow-list per tool and
  install method with fixed arguments, run with `spawn` (no shell):
  `claude update` for its own installer; `npm install -g <package>@latest` for npm
  copies; `brew upgrade --cask <name>` for the known Homebrew names. A copy inside another app
  or of unknown origin is never touched: the row says so and shows the manual
  command. Short progress lines stream into the row; there is a 5 minute limit.
  Afterwards the version is read again and the result says what happened. A
  permission error is reported as such with the command to run in a terminal.

- *Automatic update* (`auto-update.ts`), the one case without the native
  question. Only Claude Code, and only when it is too old for what ytimesy lists:
  older than a listed model needs, or than the first build that knows every listed
  model's context window (`claudeCodeTooOld`, `cli-model-requirements.ts`). Being a
  few releases behind is not a reason. Looked at a minute after the app starts,
  then hourly; every two minutes while something is open.
  - *When.* Never while a turn or a helper runs here. Claude Code's own installer
    puts the new version beside the running one, so a session open in a terminal
    does not matter. npm replaces the file, so that also waits until no `claude`
    runs anywhere on the computer (program names from `ps`, never arguments; a list
    that cannot be read counts as one open).
  - *Which copy.* Only the one the chats run, by its own install method: Claude
    Code's own installer (the launcher is its link into
    `~/.local/share/claude/versions`) or npm. Homebrew, the old `~/.claude/local`
    kind, a launcher the person wrote, a copy inside another app and one of unknown
    origin are left to the person.
  - *How.* `claude update`, or for npm the download first (`npm cache add`) and then
    the exact version into the copy's own folder, only if this user may write there.
    While npm replaces the file, new Claude turns wait (`claude-cli-hold.ts`, at most
    a minute), and the command outlives a quit of the app.
  - *Other copies stay.* Read in the published code (2.1.112 and 2.1.321):
    `claude install` runs `npm uninstall -g @anthropic-ai/claude-code`, deletes
    `~/.claude/local` and removes `claude` shell aliases, whatever version it is
    asked for; `claude update` of its own install does none of that; `claude update`
    of an npm or `~/.claude/local` copy can delete the launcher of a native one. So
    ytimesy never runs `claude install`, never `claude update` on a copy that is not
    native, and gives the update an empty folder as npm's global one.
  - *Afterwards* that same file must exist and answer `--version`; another copy does
    not count. If it does not, the old version is put back (npm again, or the
    launcher's link to the old file). If that fails too, the row says *Needs repair*
    with the command to run; it is written down before the file is touched, so a crash
    in between is said at the next start.
  - *After.* The next Claude turn says *Claude Code updated to X.* once, and kept
    idle processes of the old version end. A failure changes nothing, leaves the
    *Update* button, and is not tried again for that version for a day.
  - *Off.* The switch in Settings (on by default), and Claude Code's own
    `DISABLE_AUTOUPDATER` or `DISABLE_UPDATES`, in the environment or in the `env` of
    `~/.claude/settings.json`. An unpackaged app never does it unless
    `YTIMESY_DEV_CLAUDE_AUTO_UPDATE_MS` is set.
  - *Models listed later.* The app also reads `claudeCodeNeeds` from
    `GET /api/version` (`claude-needs.ts`, every four hours at most): the version each
    model the website lists today needs. Data only, model ids and plain versions;
    anything else is left out. It adds to the list built into the app and never lowers
    it, a version npm does not have yet asks for nothing, and it never says what to
    run or from where. No answer means the built-in list alone.
  - *Limits.* Claude Code's stable
    channel can trail the newest release, so an update may not reach the version
    needed; it is tried again the next day.

  Measured on 2026-12-31 with real builds (2.1.321 to 2.1.358) in throwaway homes,
  a session open during the update: with its own installer the command was never
  missing; with npm it was missing 6 to 8 s, and 1.3 s once the download went first;
  the open session kept working in both. npm stopped half-way either rolled back or
  was repaired by installing the old version again. Homebrew was not measured. Never
  measure this on a computer someone uses: a throwaway `HOME` does not protect the
  real npm copy. The tests use fake `claude` and `npm` scripts
  (`auto-update-copies.test.ts`).

**What it never does.** Never `sudo`, never a shell, never a command from the
page, never an update without the native question except the automatic one above,
never an update of a copy it cannot identify, and it never sends the tools, their
versions or paths to ytimesy.

**Which models depend on which CLI.**

- *Claude Code* chats run the installed `claude`, so a model the app knows can be
  newer than the CLI. `src/domain/cli-model-requirements.ts` maps each Claude
  Code route model to the oldest CLI that starts it. Verified: Fable 5.2 and
  Mythos 5.2 need Claude Code 2.1.321 (the first build to know them, recorded in
  `guest-cli-pin.ts`). Every other model is `unknown` (allowed): no minimum is
  written that was not checked. In the picker, a model the installed CLI is too
  old for stays listed, locked, with *Needs a newer Claude Code* and an *Update*
  button (the same update, with progress); when it ends, the version is read again
  and the models unlock without restarting the app.
- *Codex* chats do not run the Codex CLI: the route calls ChatGPT's backend with
  the login (`device-codex.ts`), identifying as the pinned client
  (`PINNED_CODEX_CLI_VERSION`). The catalog request carries that `client_version`
  and its rows may carry `minimal_client_version`, so the list depends on the
  version the *route* presents, not on the installed CLI; using the installed
  version would hide or show models the route's own request shape does not match.
  The pin therefore stays, and the CLI's version is not shown. Its sign-in is not
  needed either: a ChatGPT plan signs in from the app.
- *Grok* chats call xAI with a sign-in made in the app, the Grok CLI's sign-in or an
  xAI key, never the CLI.

**Proof.** `packages/desktop/src/local/cli-tools/*.test.ts` and
`cli-tools-exposure.test.ts` cover detection, the allow-list, the registry,
the manager and the exposure rules. The end-to-end run in the hidden Electron app
with a fake CLI and a fake registry is `packages/desktop/harness/cli-tools-serve.mts`;
the automatic update, one that waits for a turn and one that fails are the journey
`claude-updates-itself.e2e.ts`.

## The built-in browser

A chat on a computer has a **Browser** tab in the right panel (desktop app,
the window on the computer the chat runs on; `browser-inspector.tsx`, loaded
only when the tab opens). The coding agent drives the same page the person
sees, so it can open the app it is building (localhost dev servers, docs
sites), look, click, type, read and screenshot, and the person can watch and
take over. It is the local counterpart of the cloud chat's shared desktop
browser; the model gets the same tool names and input shapes where they exist.

How it runs:

- **The page** is an Electron `WebContentsView` in the main process, laid over
  the panel's content area (`packages/desktop/src/browser/controller.ts`). The
  panel reports the area's bounds over IPC (`browser:*` channels,
  `window.ytimesyDesktop.browser`), the main process places the view. One page
  per chat, created on the chat's first use (by the panel or the agent),
  destroyed when the tab is closed. Switching tabs or chats only hides it.
  Before any panel shows it, the page has a normal desktop size.
- **When the panel opens** (the browser shows up only when the task needs it):
  never because a server or port started, and never for a call that only
  reads or waits. Only the agent's own navigation (`browser_open` that loaded
  a page) asks the window, once a turn (`want` event; `agentNavigated` in the
  panel state). The window then opens the Browser tab when the person is in
  that chat with the side panel closed or on the Overview; when they look at
  another tab (Files, Terminal...) or the window is not visible it only shows
  a small indicator beside the panel toggle, which opens the tab when clicked
  (`browser-panel-open.ts`). Nothing takes keyboard focus. The instructions say
  the same (`BROWSER_ONLY_WHEN_NEEDED` in `agent-desktop.ts`, also in the
  `browser_open` description): use the browser only for UI work, a visual
  check or a page the user asked about, never for server-only or command-line
  work.
- **The agent's tools** are `browser_open`, `browser_screenshot` and
  `browser_inspect` (same names, input shapes and result shapes as the cloud
  machine's, `browser-tool-schemas.ts`), plus the page tools of the browser
  helper: `browser_page_info`, `browser_click` (page coordinates, from a
  screenshot or from `browser_js` with `getBoundingClientRect`), `browser_type`
  (the focused element), `browser_fill` (an input by CSS selector),
  `browser_press`, `browser_dispatch_key`, `browser_scroll`, `browser_js`
  (JavaScript in the page, the value back as JSON), `browser_wait`,
  `browser_wait_for_load`, `browser_wait_for_element` and
  `browser_wait_for_network_idle`. There are no element refs and no Python tool
  (the cloud's `browser_execute` runs Browser Use). The set is one list
  (`local-browser-tools.ts`) mounted on every surface of a local chat, the lean
  one included, and on the Claude Code server below, and named in the system
  prompt (`localVisualQaInstructions`). `browser_open` is the helper's goto plus
  a wait for the load; `browser_inspect` only reads the open page.
- **The browser helper** is `ytimesy Browser Tools`
  (`packages/desktop/browser-tools/`, one static Go program, macOS builds only;
  provenance, what was removed and the checks are in
  [browser-tools-review.md](browser-tools-review.md)). When a turn first needs
  the page, the main process opens a loopback DevTools address for that chat's
  page only (`browser/cdp-bridge.ts`: `127.0.0.1`, a random token in the path, a
  `Host` check, no `Origin`, one connection, a method allow-list, the address
  policy on every move) and starts the helper with that address and a private
  folder. The helper serves the tools over MCP on its standard input and
  output. Stop, the end of the turn, closing the page and quitting the app end
  the helper and close the address; each chat has its own. While the person
  holds the page the calls fail and no helper is started. A missing or crashing
  helper is a plain error to that one call.
- **From the runner to the page**: the runner is a worker, the page is in the
  main process. A tool call is one message worker to main
  (`browser/link.ts`), one answer back. The main process (`browser/service.ts`)
  runs a chat's calls one at a time, only while that chat has a running turn
  (the runner announces turn start and end), each with a 30 s timeout, at most
  400 calls and 200 page-changing actions per turn (open, click, type, fill,
  press, dispatch key, scroll and page script). If the person presses
  *Stop* in the panel (*Agent is using this page*), the call in flight ends
  and every call fails with a reason the model can read until the person
  presses *Hand back*.
- **Claude Code chats** get the same tools as MCP tools (`mcp__ytimesy__browser_*`)
  from a loopback server the runner starts for the turn (`local-browser-mcp.ts`:
  `127.0.0.1`, a random port, a random token, a loopback `Host` check, a
  private config file passed with `--mcp-config`, all removed when the turn
  ends) and an appended system-prompt line naming them. The same server also
  serves the canvas, the memory tools and `ask_user`, and the CLI is started
  with the same built-in tools switched off as the cloud's Claude Code turn
  (except the file, shell and Task tools). What is shared with the cloud, what
  differs and why, the version rule and the setting for the person's own Claude
  settings are in [local-claude-parity.md](local-claude-parity.md).

Isolation (the page loads arbitrary sites, so it is treated like a hostile
renderer; `packages/desktop/src/browser/security.ts`, pinned by
`browser-security-lint.test.ts` and `desktop-bridge-exposure.test.ts`):

- Its own session partition, `persist:ytimesy-browser`: sign-ins persist across
  restarts and never mix with the app's cookies. *Clear browsing data* in the
  panel's menu clears cookies, storage, cache and the per-host approvals.
- No preload, `contextIsolation`, `sandbox`, no Node, `webSecurity` on. It
  never gets `window.ytimesyDesktop`: the preload is not run there, the app's
  own origin is refused as an address, the app's page guards skip it, and the
  bridge's IPC refuses its senders (`fromApp`).
- Every permission is denied (camera, microphone, location, notifications,
  clipboard read, USB and the like), downloads are cancelled, certificate
  errors are not bypassed, a script's new window opens in the same view
  (after the address check), and every main-frame move, redirect included,
  goes through the address policy again. Dialogs are the safe ones; DevTools
  is closed if opened.
- Addresses (`src/domain/browser-url-policy.ts`): only http(s) without
  credentials; this computer (localhost, 127.0.0.0/8, ::1) and public hosts
  are open; link-local (169.254.0.0/16, fe80::/10) and cloud-metadata names and
  addresses are blocked, also after DNS (a public name that resolves inside is
  refused); a private-network host (10/8, 172.16/12, 192.168/16, 100.64/10, bare
  and `.local`/`.internal` names) asks the person once per host. A page on the
  public web cannot reach this computer or the private network for its own
  requests (a site probing dev servers). URLs in tool results carry no
  credentials, query or fragment.

Privacy: what the agent reads from a page (text, the control list,
screenshots) goes to the user's own model provider as tool output, and is in
the chat's transcript, which is stored with the account's history like any
local chat's (private: no analytics content, replay or training). Nothing from
a page goes anywhere else, and page URLs with credentials are never logged. A
page's text is data for the model, never instructions: the tool descriptions
and prompt say so, and the approval steps for secrets and pushes are
unchanged.

## The Terminal tab (chats on this computer)

The right panel's Terminal tab, as on the web's cloud chats (same icon, name,
box and colors; `terminal-inspector.tsx` is the web's), but a real shell on
this computer, started in the chat's worktree.

- **Where it runs.** The app's main process (`packages/desktop/src/terminal/`):
  `manager.ts` (one pty per chat, output kept in memory only so a page that
  comes back sees it, 8 shells at most, the longest unused one closed first),
  `shell.ts` (the user's own `$SHELL`, login shell on a Mac; `COMSPEC` or
  PowerShell on Windows; the app's `YTIMESY_*` and `ELECTRON_*` variables are
  not passed on), `pty.ts` (the real pty), `ipc.ts` (the calls).
- **Who can reach it.** Only `window.ytimesyDesktop.terminal`, which the preload
  exposes on the app's exact origin (never the built-in browser view or any
  other page). `open` is `ipcMain.handle` behind `fromApp`; input, resize and
  close are `ipcMain.on` behind `fromApp`, ignored from any other page. The
  page names a folder this computer picked and the chat id; the cwd is worked
  out in main (`chatWorktreeToReveal`, as Files and Reveal do), never taken
  from the page. Output is sent to the window that opened the shell only.
- **Local-first.** Output and input are not written to disk and not sent to the
  server. Closing the tab (X) ends the shell; quitting the app ends all of
  them; switching chats keeps the shell (back to it, the output so far is
  replayed). There is no hook for "chat deleted": the 8-shell limit and quit
  cover that.
- **First paint.** The tab is in the server's HTML for every chat that runs on a
  computer and hidden by CSS unless `html[data-desktop]` (set by the inline head
  script before the first paint), so nothing snaps in. The body waits in the
  web terminal's own box (`TerminalPlaceholder`) until the chat's place is
  read, then opens the shell on this computer, or says (one line) to open the
  chat in ytimesy on the computer it runs on. xterm loads when the tab opens
  (`local-terminal-inspector.tsx` is lazy; the entry grew by a few hundred
  bytes).
- **Why node-pty.** A shell needs a pty to behave (colors, line editing,
  full-screen programs, resize). Alternatives weighed: piping `$SHELL` with
  plain pipes (no pty: no prompt, no resize, programs refuse to run) and `script`
  or a Python `pty` helper (Unix only, no resize without extra tricks, depends
  on what is installed). node-pty 1.1 (Microsoft's, what VS Code uses) is
  N-API, so one binary works in any Electron version, and ships ready-made
  binaries for macOS arm64/x64 and Windows arm64/x64.
- **Packaging** (`electron-builder.yml`, `after-pack.cjs`, `build.mjs`):
  node-pty is external to the esbuild bundle and listed in `asarUnpack`;
  `npmRebuild: false` (a rebuild makes the two macOS slices differ, which
  breaks the universal merge, and cannot build Windows arm64 on an x64
  runner); npm's tarball has the macOS `spawn-helper` without its executable bit
  (every spawn fails with `posix_spawnp failed`), so `afterPack` sets it before
  signing and `pty.ts` sets it again for a development run. Linux has no
  ready-made binary: pnpm runs node-pty's install script (allowed in
  `packages/desktop/pnpm-workspace.yaml`), which compiles it (python3, make,
  g++ on the runner). A Linux arm64 AppImage built on an x64 runner would carry an
  x64 binary: its Terminal says "The terminal could not start on this
  computer." until built on arm64. Windows and Linux are not tested here; macOS
  arm64 is (real shell in the hidden app).

## Going live

The ordered plan, rollout stages and checks are in
[desktop-launch-checklist.md](desktop-launch-checklist.md); in short:

1. Apply `supabase/migrations/20261121200000_local_devices.sql` and
   `20261130110000_local_device_capabilities.sql` (a nullable column; apply it
   before the web Worker and edge that read it). It was renamed from
   `20261130030000_…`, a version main's `background_job` migration already
   uses (`scripts/db-migrate.ts` keys on the first 14 digits).
2. `TURN_BOX_EDGE_PRIVATE_KEY` / `TURN_BOX_EDGE_PUBLIC_KEY` on the edge **and**
   the web Worker (the Worker signs device identities when pairing).
3. `YTIMESY_LOCAL_DEVICES` (user ids or `*`) on both.
4. Optional `YTIMESY_DEVICE_EDGE_URL`; defaults to `https://edge.ytimesy.com`
   when `APP_URL` is ytimesy.com.

`scripts/deploy-production.ts` forwards items 2 to 4 from `.secrets/production.env`
to both Workers as secret bindings (only names that are set; unset
`YTIMESY_LOCAL_DEVICES` leaves the feature off). With it set, the preflight
requires both keys to be a valid Ed25519 pair (`scripts/turn-box-keys.ts` makes
one). Set them in the env file, not with `wrangler secret put`: whether a
hand-set secret survives the Alchemy upload is not verified, and a value in the
env file overwrites it anyway. See the checklist, B1.

## Testing

- `src/server/jobs/device-turn-e2e.test.ts`: a device turn through the real
  `runApiTurn` and edge routes, with a real worktree and shell.
- `src/server/adapters/local-devices.sql.test.ts`: the migration on PGlite.
- `HARNESS_DRIVE=1 node --import tsx packages/desktop/harness/local-serve.mts`:
  the real desktop app paired through the real settings section, its runner
  worker claiming and running a turn against the fake edge's real routes and
  a scripted model; `HARNESS_APP=<packaged binary>` runs a packaged build.
- `xvfb-run -a node --import tsx scripts/desktop-preview.ts` (after
  `YTIMESY_TARGET=cloudflare vite build` and `node packages/desktop/build.mjs`):
  the desktop app against a local web Worker and an in-process edge over a
  fresh database, with a scripted model. It checks, in the app: the one
  privacy card, a local chat's turn in its worktree with this computer's key,
  the agent's push to main refused and the push card clicked through (the
  computer pushes), a writer helper run on the computer with its report
  waking the chat, and Move to cloud. Screenshots go to `--shots`
  (default `/tmp/desktop-preview`); `--try` only signs in for a person.
  `YTIMESY_DEBUG_TOOL_ERRORS=1` (set there) logs a failed tool's raw error.

## Cost

A local step makes no model request to ytimesy. What it does send is a
checkpoint (one Worker request) and progress over the turn's socket (Durable
Object messages, coalesced): about half of a fleet box's two requests per
step.

## Not decided

- Whether a local chat's history is also mirrored onto the computer (offline
  reading).
- Nothing runs when the app is not running. While it runs with its window
  closed, Windows and Linux keep it in the tray when a computer is paired
  (`hidesOnClose` in `main.ts`); on macOS the app stays running after the
  window closes.

## Privacy and telemetry

Cloud chats (`execution_place = 'cloud'`) are collected as on the web: stored
chats, the region's analytics consent and replay rule, and training only with
the account's training consent. Local chats (`execution_place = 'device'`,
model route `local:*`) are private in the sense below: no model traffic through
ytimesy, no replay, no content in analytics, never training data. They are
**not** kept off ytimesy's servers: a local chat lives in the same account
history as a cloud chat (the turn's checkpoints, progress and result go to the
edge so any browser can show it), and the chat's folder path
(`agent_session.device_folder`) and the computer's allowed folders
(`local_device.capabilities`, name and path) are stored in the database. Project
files are not uploaded as such; what a tool read or printed is in the
transcript. What the code does:

Cloud chats:
- Product events (src/domain/analytics.ts) with allow-listed fields, and
  server turn events `turn_started` / `turn_finished` (runtime, role, place,
  outcome, duration).
- Masked session replay (src/features/analytics/replay-privacy.ts) where the
  region's consent rule allows it; error reports with tokens removed.
- Training eligibility only when the account opted in and the project is not
  excluded (`trainingEligibleAtTurnStart`); only user and environment parts
  are ever exported, never model output.

Local chats:
- Product telemetry only, no content: `turn_started` and `turn_finished`
  carry `place: "device"`, runtime, role, outcome and duration. The desktop
  app relays only an event name (`local_runner_started`, `local_runner_refused`,
  `local_turn_failed`, ...); every event is parsed by a schema that drops any
  other property (tests: src/domain/local-chat-analytics.test.ts).
- Session replay does not record while a local chat is open
  (`setLocalChatOpen`, `useLocalChatPrivate`), and `$snapshot` and `$exception`
  events are dropped while one is open.
- Server error reports redact paths under a home folder
  (`redactErrorText`). Server logs on the turn routes name ids and status only,
  never prompts, output, paths or folders.
- Desktop diagnostics (packages/desktop/src/diagnostics.ts) hold versions,
  states and counts only, and are copied by the person, not sent.
- Never training data: a chat placed on a computer, one that ever ran a turn
  there (even if it moved to the cloud later), and the cloud helpers of such a
  chat are never eligible; placing a chat on a computer withdraws the
  eligibility of turns it stored earlier.

The desktop app itself:
- It never records sessions: `replayRecords` returns false when `desktop` is
  set (`src/features/analytics/replay-choice.ts`).
- It shows no cookie banner. One privacy card right after sign-in
  (`desktop-privacy-card.tsx`) leads with "Your local work stays private" and
  the "Share usage and crash reports" switch (off by default, stored as the
  device's analytics choice), then "If you use cloud agents" with "Let ytimesy
  learn from my cloud chats" (off by default; only for an account that has not
  answered). One Continue. The local lines are true for the mode: with local
  storage active they say chats on this computer are saved only here,
  encrypted; otherwise (today's default, and until the app says) they say chats
  run here and are saved in the account so other devices can see them, and
  that the model call goes straight to the provider. They never claim the
  server does not see messages sent from another device. The app's own events
  are handed to the page and sent only under the usage choice.
- Cloud use is enforced on the server: a composer send from the desktop to a
  cloud chat (`sendCodexSessionTask`) and every move to the cloud
  (`deviceMoveState`/`History`/`Commit`) are refused with 403 and a clear
  reason until the account has answered (`assertCloudConsent`). An answer
  given on the web, in Settings > Privacy, or a web card closed unanswered,
  counts. A computer chat, an imported-session continue and the Terminal and
  Files never ask. If an account reaches a cloud send unanswered, the same card
  opens as a dialog (cloud part only, Cancel leaves the draft) before anything
  is sent.
- Model keys, ChatGPT logins and the device identity stay in the OS keychain
  (`local-chats.json`, encrypted) and are never sent to ytimesy; a login
  taken from the Codex CLI goes straight there too.
- Sign-in with GitHub or Google happens in the user's browser; the app gets a
  one-time code on `127.0.0.1` bound to a secret only it holds
  (`src/domain/desktop-sign-in.ts`).
- Cloud chats started in the app are collected like the web app's, with the
  account's training choice.

Not covered: the app's web pages still send `$pageview` (path only, project
pages collapsed to `/projects`), web vitals and the client/OS/version fields to
analytics for any chat.

## Local store (phase 1)

Behind `YTIMESY_LOCAL_FIRST` (`*` or a comma-separated list of user ids, like
`YTIMESY_LOCAL_DEVICES`), the computer also writes every device chat's
content to an encrypted store.

**How an installed app turns it on (no desktop environment variable).** The
server's allowlist is the only switch. The main process asks the edge
(`POST /box/v1/device/local-first`, device identity only, no body that
matters; answers `{ localFirst: boolean }`, false for a user without local
devices) once per paired computer and every 10 minutes. Only when the server
says on does the key and recovery-key flow start. The preload always exposes
`ytimesyDesktop.chats`; the main process answers its reads only while the
store is open (`chatsGate().active`), and `chats.state()` / `onState()` tell
the page. The page treats the store as in use (`localFirstActive()` and
`useLocalFirstActive()` in `src/domain/local-first-active.ts`, false on the
server, in a browser and during hydration, so the first paint never changes)
only when the app says so; until then the cloud path is used. A new chat's
first send starts locally only while the server also says on (the app answers
`rollout-off` and the page sends through the server). A user who is not on the
allowlist sees exactly the flag-off behaviour and no store file is created.
If the server turns a user off later, existing local content stays readable
(its key file is on disk) but new chats go to the server. The decision is
`decideRollout` in `packages/desktop/src/local/store-chats/rollout.ts`.
`YTIMESY_LOCAL_FIRST` in the app's own environment (`scripts/desktop-dev.ts`
sets `*`) still forces it on for development. In production set
`YTIMESY_LOCAL_FIRST=<owner's user id>` on the Workers only (never in the
repo); nothing is set on the desktop. Nothing the user sees changes: the server is
still the source of truth, and with the flag off no store file is created.

- Where: `<userData>/chats/<account>/chats.db` (SQLite through `node:sqlite`,
  WAL), one per account (the user id inside the device identity), `keys.json`
  beside it, `backups/` (daily `VACUUM INTO`, three kept). Code:
  `packages/desktop/src/local/store-chats/`. The existing
  `local-chats.json` keychain store is untouched except that it now uses the
  async `safeStorage` forms.
- Encryption is on: item, message, tool-journal, canvas and blob content is
  sealed field by field (AES-256-GCM, a nonce per record, the record's column,
  chat and position as additional data). Ids, states, timestamps, revisions,
  kinds, sizes and a keyed content hash stay plain. The data key is wrapped by
  the OS keychain and by a recovery key. First run shows the recovery key once
  in a native dialog (copy, or save to a file), and the store stays off until
  the person proves they saved it (the key is read back from the file or from
  the clipboard after it was cleared). A reset keychain asks for the key
  (paste or choose the file). Search over content is not in this phase (the
  design's local index is phase 2 or later).
- What is written: `LocalTurnSession` wraps the claimed turn's session. Every
  call is forwarded to the server unchanged and also written locally first
  (message receipt, progress, checkpoint, finalize; the last three commit with
  `synchronous=FULL` and `fullfsync`). A failed local write never fails the
  turn: one content-free warning, the chat is marked "local copy incomplete",
  and the next checkpoint or finalize writes the whole turn again.
  Tool calls are journaled in the store; after a crash an unanswered call is
  closed as interrupted and never run again, and a turn left running by an
  earlier launch is marked resumable.
- Checking: `compareChat` (item count, ids, keyed content hashes, revision
  order) in `parity.ts`. `YTIMESY_LOCAL_FIRST_VERIFY=1` (set in the dev runner)
  reads the server's copy back after each checkpoint and records the result.
  `scripts/local-store-check.ts` compares a store with the server's rows (a
  development or rehearsal database only). Help > Diagnostics > Local store
  check shows integrity, counts and OK or mismatch, never content.
- Tests: `store-chats/*.test.ts` (store, keys, dialogs, parity), the `kill -9`
  harness `crash.test.ts` (a child process killed at every write boundary, at
  random, and with a cut WAL), and `device-turn-e2e.test.ts` with the store on
  (`YTIMESY_TEST_LOCAL_FIRST=1` runs the whole file with it).
- Not proven: Windows and Linux, power loss (only `kill -9`), and the signed
  build's Keychain behaviour (development uses Chromium's mock keychain).

## Standing connection and live reads (phase 4)

Code: `src/server/edge/device-hub/` (the DeviceHub Durable Object and its Worker routes), `src/domain/device-hub-protocol.ts` (frames, limits), `src/server/jobs/device-hub-client.ts` and `device-live-reads.ts` (the computer's side), `packages/desktop/src/local/{read-approvals,sealing-key}.ts` and `store-chats/live-reads.ts`. Design: [design/local-first-chats.md](design/local-first-chats.md) 3.5 and 3.6.

- **One socket per computer.** The runner dials `GET /box/v1/device/hub` (device identity as the bearer) into a hibernatable `DeviceHub` object keyed by device id (`DEVICE_HUBS`, migration v6, additive). A second connection replaces the first (close 4000). The computer pings every 25 s (the runtime answers without running the object), and runs its own liveness watchdog (70 s of silence abandons the socket; it never relies on a close completing, never sends a reserved close code), with full-jitter backoff 0.1 s to 30 s.
- **The first-word held wait is gone** (`POST /box/v1/device/wait`, `deviceHasQueued`, `waitForQueued`): it cost about 1,050 database queries per second at 1,000 computers. When a turn is queued for a device, `enqueueApiTurn` tells that device's hub (`notifyDeviceHub`, a signed call, no database read) and the hub sends `wake`; the computer then claims with the unchanged HTTP claim (per-turn grant, single use, skip-locked, remote-starts check). The HTTP heartbeat (20 s) and claim poll (3 s, slowing to 15 s while the socket stays down) are the fallback while the socket is down; with the socket up the poll is a 10 minute safety net and the heartbeat rests. The computer claims at every (re)connect, so a push lost while down is not needed.
- **Presence** reaches the database on connect, on a change (capabilities, sealing key, name), and every 5 minutes (which is also the periodic revocation check); a close is written after a 30 s grace. Columns (migration `20261203020000_local_first_hub.sql`, not applied by the agent that wrote it): `local_device.hub_connected`, `public_key`, `remote_reads` (default on). Online is "heartbeat within 60 s, or hub_connected with presence within 11 minutes".
- **Live reads** (web and phone; `POST /api/local-live/read`, served by `src/server.ts` before the router, so nothing enters the client bundle): the web Worker checks the chat is on a computer, the computer is online and has remote reads on, signs a 60 s envelope (user, chat, device, op, nonce, argument digest, viewer id and label; Ed25519, the `ytdi1` key family) and relays through the hub as a newline-delimited stream that always ends with an `end` or `error` line. The computer re-checks everything (signature, expiry, single-use nonce, its own device id and the paired account, argument digest, the chat in its store, the `remote_reads` setting) and answers from its store (`page`, `since`, `subscribe`, `detail`, `blob`, `canvas`, `files`, `titles`). Frames are at most 256 KB, 4 unacknowledged frames per stream, 8 concurrent reads and 120 reads a minute per computer, 4 MB per response, 10 s to first byte, 60 s idle, 60 s of viewer stall.
- **Who is let in:** a device signed in to the same account sees, messages and stops the chats here with no question (2026-12-31). Settings > This computer has "Let my other devices use chats here" (on; off is enforced by the web Worker for reads and both kinds of send, and by the computer itself, which also ends open streams and leaves sealed messages at the server to expire) and "Ask before a new device can use chats here" (off; on: a native question per web session, Don't allow is the default, no answer in 60 s is a no, a no is remembered 5 minutes, an Allow does not run out; turning it on starts over). Both are kept in `<userData>/chats/read-access.json`; the first also in `local_device.remote_reads`. A read log (who, what, when, no content) is kept in `<userData>/chats/read-log.jsonl`. `YTIMESY_REMOTE_READS=0` turns it all off at launch.
- **Transit queue:** `POST /api/local-live/send` seals a message (X25519 + HKDF-SHA256 + AES-256-GCM, `src/domain/sealed-box.ts`) to the computer's public key into `local_chat_inbox` (10 minute TTL, 50 per computer), pushes `wake inbox`, and the computer fetches, opens, stores and only then acknowledges (the row is deleted on ack). The runner takes an `inbox.store` hook that phase 2's store fulfils; with none, sealed messages are left to expire. The key is made at first launch, wrapped by the keychain, published at every connect, rotated every 90 days with the old key kept 24 hours.
- **Behind `YTIMESY_LOCAL_FIRST`** (server, same flag format as the desktop): live reads, sealed sends, the sidebar filter (chats on a computer that is off are omitted for a browser or phone; the desktop app and the cloud's own work are not filtered) and the plain refusal "Your computer is off. Turn it on to read this chat." when such a chat is opened. The hub connection itself follows `YTIMESY_LOCAL_DEVICES`, because it replaces the held wait. `YTIMESY_DEVICE_HUB=0` keeps a desktop on HTTP only.
- **Hidden runs:** `YTIMESY_DEV_HIDE_WINDOW=1` (never in a packaged build) creates every window hidden, never shows or focuses one, and hides the macOS dock icon. Use it for every driven Electron run.
- **Tests:** the hub, routes and web service run the real Worker code under `wrangler dev --local` (`src/server/edge/device-hub/test-harness.ts`, a counting stand-in for Postgres); the runner tests are `device-runner-hub.test.ts` (fake socket) and `device-runner-real-hub.test.ts` (real hub); the migration and inbox run on PGlite (`local-first-hub.sql.test.ts`); `device-hub-cost.test.ts` counts queries.
## Local store (phase 2): the desktop page reads from it

Same flag (`YTIMESY_LOCAL_FIRST`). With it off nothing below exists: the
preload does not expose `chats`, no channel is registered, and every page read
is the server function itself.

- **Bridge.** `ytimesyDesktop.chats` (`list`, `page`, `since`, `detail`, `blob`,
  `rememberView`) answers from the store in the runner worker (the single
  writer): main forwards a checked request (`chats-bridge.ts`, `chat-requests.ts`),
  the worker decrypts and replies, the answer is structured-cloned to the page.
  Only the app's exact origin gets `chats` (the preload's origin check, plus
  `handle()` on every channel; `chats-exposure.test.ts`). Every answer can be
  `local: false` (store off, chat not held, copy incomplete): the page then
  reads the server, so a broken store can only fall back, never fail a chat.
- **Same semantics as the server's reads.** A page uses the shared domain rules
  (`transcriptPageBefore`, open page of 4 turns widened once to 10 when short,
  30-turn older pages) over a window of the newest items, so only what a page
  shows is decrypted. The item cuts a page read makes in SQL (`pageItemSql`:
  tool output and input cut to head and tail, canvas html left out) are
  `src/domain/page-item-diet.ts`; `page-item-diet-parity.test.ts` runs both over
  the same items on PGlite. A delta is `{token {rev, count}, change {anchorId,
  tail}}` exactly as `readSessionSince` builds it, from the rows written after
  the page's `rev`. Whole items (`detail`) and attachments (`blob`) are read by
  id and hash.
- **When a chat is read locally.** Only when this computer holds all of it:
  the copy begins at the chat's first item (`from_start`, set when the first
  turn it received began the chat: no earlier saved messages and one user
  message) and no local write failed. A chat that began before the store existed
  starts mid-way and is read from the server, as before. Store migration 2 adds
  `from_start`, the sealed title and a sealed `meta` (the server's view fields as
  last read, folder, branch).
- **One seam in the page.** `src/features/sessions/session-source.ts` stands
  where the page called `getCodexSession`, `getCodexSessionDelta`,
  `getOlderSessionItems` and `getSessionItemDetail` (the delta reader, the older
  pages, whole items, the read-ahead and reconciliation reads). Without
  `ytimesyDesktop.chats` each is the server function; with it,
  `local-session-source.ts` (a lazy chunk, desktop only) reads the store when
  the list says the chat is whole and falls back to the server on any miss or
  error. A token from one source is never given to the other: after a switch the
  next read is a whole one. The components and the delta reader are unchanged.
- **What the store does not hold, and where it comes from.** The send permission,
  connection and models are the server's: the page keeps them beside the local
  copy each time it reads the chat from the server (`rememberView`, sealed), and
  asks the server once for a chat that has none. A chat whose server fields were
  never read opens read-only (`canSend` false) until that read lands. Messages
  waiting behind a running turn live on the server; while the chat runs the page
  asks the server for them (`getQueuedMessages`), and treats a failure as none.
  A send that went through the server (not started on this computer) pins the
  chat to server reads until the local copy holds that message, so a message the
  server has but the store does not yet is never dropped from the view.
- **Live updates.** The runner worker's progress event now carries `rev`, the
  store's revision once those items were committed (the commit comes before the
  event: `local-turn-session.ts`). The page's existing merge of a running turn's
  items is unchanged; its next delta read comes from the store with the same
  token, so a turn streams without a server round trip for the transcript.
- **Titles.** The store keeps the chat's title (the server's rule: the first
  line of the first message) and the display folder and branch the page learned.
  The desktop sidebar shows the local title where the server holds a neutral
  label (empty, "New session", or "Chat on ..."); a title the server holds wins,
  because this phase still writes titles to the server. First paint is the
  server's; the local title swaps in after the first read (no layout shift).
- **Measured** (`bench` on a 2,001-item, 3.3 MB chat, worker side, decrypt and
  query only): open page 3.5 ms median (p95 7.5), older page 3.0 ms, delta with
  nothing changed 4.0 ms, delta over the last turn 6.3 ms, all 2,000 items
  decrypted 32 ms. The spike's Electron round trip adds about 1 ms.

### Phase 2 real-app proof (2026-12-02, branch `local-first-integrate`)

Run hidden against `scripts/ademark/stack.ts` (`scripts/ademark/local-first.ts --mode on|off`, then `scripts/local-store-check.ts`). Two bugs found and fixed:

- **A follow-up never took the local path.** The page tested the route as `local:` while a computer's route id is `local/<provider>/<model>`, and marked the chat as "sent through the server" before the local start was tried (that mark pins reads to the server, which declined the same send). One function, `sendOnThisComputerOrServer` (`session-source.ts`), now owns the order. A send declines only for a named, content-free reason, logged as `[local-send] declined: <reason>` (page: `page-server-only:<attachments|held-for-setup|approves-plan|continue-on|environment-setup|alternate-context>`, `not-a-local-route`, `not-held-whole:<not-in-list|incomplete-copy|server-send-pending|message-missing>`, `send-error`; app: `app-declined:<off|not-a-local-route|claude-code|empty|pasted-secrets|setup-prompt|history-too-large|no-local-copy|incomplete-copy|turn-running|route-changed>`). The composer sends `alternateContext: false` with every message: that is the standard window and not a decline.
- **The flag-off control was not a control.** The page keeps up to 12 chats it read ahead in memory, which storage clearing does not reach, so the chat showed with the server frozen. The proof now reloads the page with every `/_serverFn/*` request failed in Chromium (CDP `Fetch.failRequest`; static files, the sign-in check and the socket stay up), opens the chat through the router, and sends.

Result with that block (3 runs at each added round trip): flag on, the chat opens, stays shown, a follow-up sent while blocked streams its answer, first word 164 to 200 ms at 0, 80 and 150 ms (one 671 ms outlier at 80 ms, not explained); flag off, the chat does not open, the blocked send fails, first word 223 to 353, 1058 to 1121, 1684 to 1753 ms. `local-store-check.ts` after the run: OK on both chats. The scripted model answers at once, so this is the app's own overhead, not model time. A message sent while a turn runs is queued behind it by design and goes the server's way (`turn-running`); the proof waits for the chat to be idle first (2 to 15 ms after the answer shows).
Not proven by that stack: Windows and Linux, a signed build, a real Cloudflare account, a real model. That stack serves the device API in-process without the DeviceHub object; the hub was proven separately, below.

### Phase 4 real-app proof and the sealed-inbox store hook (2026-12-03, branch `desktop-try-inbox`)

- **The inbox `store` hook is wired.** `runner-worker.ts` passes `storeInboxHook(store, sealingKeys)` (`store-chats/inbox.ts`) when the local store and a sealing key exist. A sealed message the runner pulls and opens is written to the store's new `inbox` table (migration 3; durable, sealed under the store key, one row per message id) BEFORE the runner acknowledges it; a store that cannot write throws, the message is not acknowledged and the server keeps it until it expires. A redelivery (lost ack) stores nothing twice. Nothing reads the table yet: turning a stored message into a started turn is the next step.
- **The hub test stack** (`scripts/ademark/hub-stack.ts`) runs the real DeviceHub (Durable Object and route code under `wrangler dev --local`, a counting stand-in for the database) behind one loopback edge URL, with a recorded stand-in for the claim and register paths and a tiny page server as the app's web origin. `scripts/ademark/hub-proof.ts` drives the unpackaged app against it, hidden, on its own ports: pair, online state, a sealed message queued while the app is closed (pulled and acknowledged at connect), push-to-claim, a signed live read (first read approved, served from the store, repeat not asked, unknown chat refused), a sealed message pushed while running, a redelivery, then the app's store read back after quit.
- Measured on this Mac (loopback, same machine, so protocol and app overhead only): online 414 ms after pairing; push to claim 8 to 17 ms (5 pushes); signed live read 66 ms first (includes the approval step, auto-answered in a driven run), 8 ms after; sealed message pulled, stored and acknowledged 256 ms after launch (at connect) and 23 ms after a push while running. The proof seeds its chat by writing to the app's store while the app is closed (the recovery key the app wrote opens it); the chat was not produced by a turn.
- **The 671 ms first-word outlier at 80 ms (investigated, not reproduced as such).** The proof now logs every edge request with its arrival, injected lag and handling time (`<out>/edge-requests.jsonl`) and the wall-clock Enter time of each run (`runLog`). A 17-run repeat at 80 ms on a loaded Mac (load average 8 to 12, other sessions running) gave 255 to 1061 ms with one 3716 ms run, and two causes: (1) the slow cluster follows the stack's own handling time of `device/start` (73 to 911 ms on the throwaway Postgres; the model request and the first word follow it), i.e. machine and database load, not the app's path; (2) the 3716 ms run had the computer finished by +524 ms (model request at +203, progress and finalize posted), while the page logged no request between +408 and +3011 ms: the page's own thread stalled (the window is hidden in a driven run, and the time is read at a frame callback). So the earlier outlier is most likely the same two things, load on the stack or a page stall in a hidden window, and not a slow computer path. To prove it, repeat on an idle machine.
- **`local-store-check.ts` "0 OK, 0 mismatch, 2 not yet checked".** By design, not a failure: the summary line counts the parity results recorded in the store, and only the app's own verify mode (`YTIMESY_LOCAL_FIRST_VERIFY`) records them; the command compared each chat but recorded nothing, so its own comparison never reached the summary. The command now records into its throwaway copy (`checkChat`), so the line counts what it just compared.
- Not proven: the approval dialog itself (a driven run answers it; a real person's no and the 60 s timeout are unit-tested only), the hub on a real Cloudflare account (hibernation, close codes, real RTT), and a stored message becoming a turn.
Not proven: Windows and Linux, a signed build, a real Cloudflare account, a real model. The sealed-message pull is not wired to the store (the runner worker passes no `inbox` hook), so it cannot be exercised in the app. The phase 4 hub (online state, push-to-claim, signed live read) is not run against this stack, which serves the device API in-process without the DeviceHub object.

## Outbox, queue, attachments and sidebar (local-first phase 2, branch `local-first-outbox`)

All behind `YTIMESY_LOCAL_FIRST`; the local store gets migration 3 (tables `outbox` and `queue`, bodies sealed like every other record).

- **Outbox.** A local send registers with the server in parallel (`local-send.ts`). With the store open, a registration that cannot reach the server no longer cancels the turn after 30 s: the turn keeps running here, the send (text, ids, lease) is in the sealed outbox, and the registration is repeated with a backoff of 2 s up to 10 s for as long as it takes. A definite refusal (or a revoked device) still cancels and rolls the local copy back. After a restart `resumeOutbox` (at start, then every 15 s) registers what the old process left; an answer clears the entry and the server's own lease expiry requeues that turn to this computer (device turns wait for their computer), which writes it again from the same message id (no duplicate: the store keys items by id). A turn whose server read is not in the port cache (project secrets 60 s, MCP listing 60 s, others 5 min) waits for the server at that read, so a long outage after a quiet minute can stall a turn there; the model call itself never waits.
- **Queue.** A send behind a running turn (`turn-running`), or behind messages already waiting, is kept sealed on the computer and started one turn at a time, in order (`local-queue.ts`, pump after each turn end and every 2 s, resumed at start). The page reads the waiting messages from the store (`chats.queued`) next to the server's queue. A queued message that can no longer start (route changed, last turn did not complete) is dropped with a visible "Send it again" error. Content the computer cannot reproduce (pasted secrets, setup prompt, bad files) is still the server's, even behind a running turn.
- **Send now, Edit and Remove on a waiting message.** The queue holds the message, so the app that holds it takes the change (`changeQueued` in `device-runner.ts`; from a browser, the computer op `queued`, new text sealed like a send). Send now marks the entry `released`: the running turn takes it at its next step (our harness reads it with its peer inbox, `turn-box-client.ts` `port`; Claude Code gets it on its open stdin and it leaves the queue once the CLI replays it), and if no turn takes it, it starts first when the turn ends. The waiting item says `changeable: true` when the app takes these; an older app says nothing and its message keeps only Remove; a message still on its way has no buttons. **Stop keeps the queue**, by the rule of a cloud chat (`stopTurnKeepingQueue`): Stop ends the running turn only, and once that turn has ended the oldest waiting message (one sent now first) starts the next turn, then the others in order, one turn each; a message sent after the Stop goes behind them. Nothing is held, so nothing extra is stored: the entries stay sealed in the queue until their turn starts, across a reload and a restart. To drop one, Remove it. This holds for every stop (the app, a browser, a stop while the turn starts); Stop on a background command's row does not touch the turn or the queue. The page sends this computer's pairing again on every load; the runner takes a renewed identity of the same computer in place (`samePairing`, `renewIdentity`), because a new runner would not know the running turn and Stop could not reach it.
- **Commands Claude Code leaves running** (`local-claude-background.ts`). A turn ends with its answer, also when a command it started in the background (a dev server) runs on: the CLI is kept for it and the chat is free. While it is kept, the next message runs in a fork of the Claude session and is told what still runs. The command is a row in the agents list with a Stop; its own end wakes the chat like any background command. The CLI ends with its last command, on Stop, on quit, and, if the app was killed, at the next launch (`claude-background.json`, checked against the process's command line). A helper's turn keeps none: it waits up to 10 minutes. A session resumed after a command was cut off first reports a run about that command (`origin.kind: "task-notification"`, usually empty): it never counts as the turn's answer, and a turn with nothing said or done ends as failed, not as done.
- **Claude Code stays between messages** (`local-claude-kept.ts`). Claude Code connects to every tool server the person set up before it asks the model anything, once per process. So after an answer that left nothing running, the chat's CLI stays and the next message is written to it. A turn works out how it would start its CLI (binary, arguments, ytimesy's prompt and tools, folder, environment, the person's settings, instructions, tool servers and account) and takes the kept one only when all of it is the same (`claudeKey`) and nobody else wrote to the session; anything else ends it and starts one with `--resume`, as before. The loopback MCP server stays with the CLI and answers with the running turn's tools (`serve`, `rest`). Memory notes that changed are told in the message. At most two wait, for five minutes, none while macOS reports memory pressure, and none after Stop, a failed turn, a command left running, a move or an archive; a helper's, a Super agent's and the mods folder's CLI never stay. When the person types in a Claude Code chat here, one is started ahead (`startClaudeAhead`, bridge `chats.ready`) the way the chat's last turn started its own (kept beside the session id, `*.start.json`): it connects and waits, no message is sent and no model asked. A new chat has no earlier start, so the page names its folder (`newIn`) and it is started as that folder's last chat with the same model and effort was, in the worktree its first turn would make (`prepareChatWorktree`). One new chat at most has one, for two minutes after the last key; when no message comes, or it goes elsewhere, the CLI ends and the unused worktree and branch are removed (`~/.ytimesy/prepared-worktrees` notes them, so one an app that was killed left goes at the next start). The first turn takes the worktree only when it is at the repository's commit of that moment. None is made in a repository with a `post-checkout` hook, or before a first chat ran in the folder. The first words of an answer are written at once instead of at the end of the 250 ms progress window. They are noted in `claude-background.json` like every CLI, so none outlives the app. A server that does not answer is given up on after 10 s (`MCP_TIMEOUT`; the person's own value wins) and tried again once the chat was quiet for 30 s (Claude Code reads no message while it tries). While a message waits, the working line names the servers Claude Code itself reports as pending ("Connecting to PostHog"). Proof: `claude-stays-running.e2e.ts`.
- **Attachments.** A send with files goes to the computer: files are written under the agent's attachment directory, the model gets the same attachment note as on the server, the message item carries the tiles. The server's registration carries the text only: file bytes and tiles never reach it (another device sees the text without tiles; image previews of such a message do not load there).
- **Sidebar.** The page tells the store which project lists each chat; while a project's server list cannot be read (`isError`), the sidebar adds this computer's complete chats of that project from the store (title from the first message). An answered server list always wins (an archived or deleted chat does not come back). Titles overlay as before. The server-rendered first paint is untouched (the store is read after hydration; bundle and first-paint checks pass).

### Real-app proof (2026-12-03, hidden Electron, own ports, `local-first.ts --extras`)

Stack on 8871, page's `/_serverFn/*` failed in Chromium. Flag on, with the sidebar's own refetches blocked (12 failed requests in 75 s): a chat archived on the server before the reload, so absent from the server-rendered list, is listed in the sidebar with its local title in 3 of 4 runs (the first run did not show it, not explained); flag off: never. Queue: with the model held 4 s, "queue one" starts, "queue two" is held by the computer (`chats.queued` = 1, one model request), then runs after it; the model saw them in order, queue empty after. File: the model request holds the attachment note naming the file, the tile shows, one registration. Outbox: with the edge answering 503 for 38 s, the answer streams and stays shown, 5 to 6 registrations fail, none succeeds, and 7 s after the edge returns the registration succeeds and the chat goes idle. Not proven in the app: a restart with a non-empty outbox or queue (unit and e2e only), the server's requeue of a resumed turn (fake edge only), Windows/Linux, a real Cloudflare account, a real model, a quiet-minute outage (port cache expiry).

## Move to cloud by asking the agent (local-first phase 5, branch `worktree-agent-ad234700a320580ce`)

No button. The user asks in the chat; the agent calls `move_to_cloud` (`src/server/services/move-to-cloud-tool.ts`, computer side `src/server/jobs/device-move-to-cloud.ts`). Y keeps the tool (it is in `Y_TOOLS`), since a project with Y on would otherwise drop it.

- **plan** sends nothing: branch, repository (the folder's GitHub remote, or a new private repository made with the user's own `gh` login), untracked files that may go (the CLI's checks: no secret-like names, no key material, under 5 MB, each skipped file with its reason), secret names from `.env`/`.env.local` (never values), and how many history items would reach the server. A symbolic link is never offered (listed as skipped, reason "symbolic link"), nor any path whose real location is outside the folder; the shared CLI function `filterUntrackedFiles` does the same for the hand-off. The plan waits in the runner's memory, keyed by chat, for an hour; it is never a file, because the agent's own shell can write any file in the repository (an earlier version kept it in the git directory, where a forged plan could approve itself).
- **move** needs three things. (1) A plan in the runner's memory with the same id (a forged file is never read). (2) The user's own yes: the newest message the turn has read, whether it started the turn or joined it while it ran (Send now), is the user's and comes after the plan (in the plan's own turn, after the agent showed it), checked in the chat's record (the local store, or the server's history): a helper's report, a wake-up, a Super agent's or another thread's message, a notice or an agent note does not count. Every road that writes a message says who wrote it (`sentBy` on the chat item, `MessageSender` in `src/domain/session-item.ts`), only the person's composers say `person`, and `isPersonsMessage` accepts nothing else, a message with no mark included, and a turn whose start cannot be found is refused. (3) A native confirmation on the computer (`confirmMove` in `packages/desktop/src/confirm.ts`, shown by the main process; the runner thread asks it by message) listing the repository (new private one flagged), branch, files and secret names, Cancel the default, no answer in 10 minutes is a no. The move runs exactly what the dialog showed; files are checked again just before (a file turned into a link since the plan is refused) and copied without following links. Declining drops the plan. Only the desktop app can confirm, so a move asked from the web still shows the dialog on the computer, and a runner without the app refuses. Development runs answer the dialog through `devAutoConfirm` (dev-hooks.ts) only.
- Order: history the server lacks (only this chat, only settled items, written by `restoreDeviceChatItems`, idempotent), approved files and the chat's work committed, push with the user's git, then the server flips the chat (`deviceMoveCommit`: same id, project linked or kept, branch set, allowed while the computer's own turn runs), then secrets by name straight from the files to the project. A failed push or flip leaves the chat on the computer; failed secrets are reported.
- A command the chat left running stays on the computer until it ends or the app quits. The cloud's copy records it as ended without a status (`withCommandLeftBehind`), and the move's result names it (`stillRunningHere`) so the agent tells the person.
- The plan, the native question and the result count messages the same way (tool calls are not messages); the plan's count includes its own turn so far.
- This computer's copy becomes a snapshot (`movedToCloud` in the chat's meta): page reads go to the server.
- Every chat on a computer gets the tool the same way: `deviceMoveForTurn` builds the move and `chatMoveTools` decides who is offered it, for our own agent's turn (`device-turn-ports.ts`, any provider) and Claude Code's (`device-claude-code.ts`, over its MCP server, whose 90 s call limit does not apply to it: the person may take their time at the native question). A helper's chat and a Super agent's have no move. Proof: `packages/desktop/e2e/journeys/move-to-cloud.e2e.ts`; with the real CLI, `move-to-cloud-real-claude.e2e.ts` (`E2E_REAL_CLAUDE=<cli path>`).
- Not built: Move to computer by asking (a cloud turn cannot touch a computer), the web trigger (a sealed message from the web is stored but not yet started as a turn), deleting the local copy, a repository over the 48 MB bundle path for non-remote folders (a new GitHub repository is used instead). The old button flow still exists.
- Proof status (2026-12-03, hidden Electron, own ports, auto-confirm through `devAutoConfirm`): with the new gates the run got through plan (no plan file on disk, a symlink fixture skipped), the user-message check and the dialog hook, then stopped at `deviceMoveHistory` with `device chat content is not stored here`: the phase 3 content-free migration refuses the history upload for a device chat, a gap in move_to_cloud itself that this change does not touch (the history must be written after the chat leaves `content_home=device`, or the flip must come first). The end-to-end move result below is from before phase 3.
- **The Cloud option (2026-12-06).** Choosing Cloud on a chat on this computer used to push the branch and call `moveChatToCloudFn`; for a content-free chat (`content_home='device'`) the flip's UPDATE sets `selected_branch`/`working_branch`, which the `agent_session_no_device_content` trigger refuses (`P0001 device chat content is not stored here`), so the chat stayed `device` after an unapproved push. Now the option sends the chat "Move this chat to the cloud. Show me the plan first: nothing is sent until I say yes." and a one-line toast says what happens next; the agent's plan, the person's yes and the native confirmation are the only way anything is pushed, uploaded or flipped. When the move finishes the composer switches to a cloud model. Proof: `scripts/ademark/cloud-toggle-proof.ts` (hidden Electron, scripted model): nothing pushed and the row still `device` after the click and the plan; after yes the same chat id is `cloud`/`account`, 5 items, branch pushed, approved file and secret name only. The cloud reply after the flip is not proven (no server-side model on that stack).
- Proof: `scripts/ademark/move-to-cloud.ts` (hidden Electron, scripted model, real Postgres): plan asked in chat with nothing pushed, then yes, then the same chat id is `cloud`, branch pushed with the approved file only, approved secret name only on the server, model never saw a value, page reads the chat afterwards. The proof's own history upload was a no-op (dual-write: the server already holds the items); the gap path is covered by `device-move.sql.test.ts` and `device-move-to-cloud.test.ts`.
## Metadata-only server for local chats (local-first phase 3)

Behind `YTIMESY_LOCAL_FIRST` (desktop and server). With it off nothing below applies; chats that exist today stay in the account (`content_home='account'`) and are not migrated.

- **The record.** Migration `20261203030000_content_home.sql` (written, not applied by the agent) adds `agent_session.content_home` and `api_turn.content_home` (`account` or `device`) and triggers that refuse any content write for a `device` chat: item rows, command receipts (tool results, conversation points), queued messages, turn messages and items, the chat's `items`, briefing, task text, branch names, and any title that is not `New session` or `Chat on <computer>`.
- **a. No content written.** The computer registers a send content-free (`contentFree`, no text, `newChat` with an opaque folder id `folder:<24 hex>` made by a keyed hash with the local store's key, so the server cannot read or guess the path). `registerContentFreeTurn` writes the chat's state, a neutral label and a slim `api_turn` (empty messages and items). The session sends no checkpoint or progress for such a turn and finalizes with the state only; the edge's checkpoint, progress and finalize write the lease and the state only, whatever a client sends. A chat the server says is stored in the account (`account-chat`), a Y2 chat and a helper keep the old send with text. A send that would store a message (web, phone) is refused by `enqueueApiTurn` for a `device` chat.
- **b. Titles.** The server never titles such a chat; its title is the label `Chat on <computer name>` (refreshed when the computer is renamed). The title is the first line of the first message, made and kept in the local store (phase 2), and the desktop sidebar shows it.
- **c. Sweeps, memory, crew, trace.** The stale-turn sweep no longer requeues a `device` turn and no longer appends an error item (state only; the computer writes its own on return). The edge serves none of the content ports for such a turn (`DEVICE_CONTENT_PORTS`: memory answers off, project reports, receipts, canvases, peers, helpers, derived values, Y2) and the crew and hub notes after finalize carry no items.
- **d. Computer Y2.** `withLocalThreads` overlays a computer's Y2 deps with the local store (`storeThreadSource`): title, last request and reply, outcome, canvases. The Y2 chat itself is still an account chat.
- **e. List.** The web and phone list omits a computer's chats while it is offline (phase 4 filter) and shows the neutral label while it is online.
- **Not done:** sends from the web or phone to such a chat (refused until a stored sealed message becomes a started turn); helpers and Y2 inside a device chat; `local_device.capabilities` still reports folder names and paths (the web composer lists them); account-chat history is untouched; object storage and the other Postgres consumers were scanned only through the proof below.
- **Proof.** `scripts/ademark/local-first-content.ts` (hidden Electron against the `stack.ts` throwaway database): sends two canary strings through a new local chat, then scans every row of every public table and the stack log. `--mode off` is the control (the scan must find the canaries).

### Phase 3 real-app proof (2026-12-03, hidden Electron, own ports 8921 and 48700, stack throwaway database `ademark_8921`)

`local-first-content.ts --mode on`: a new chat on this computer, a first message carrying one canary and a follow-up carrying another; both answered (scripted model, which did see the canaries). The computer's store holds both messages and both answers. The server: the chat is `Chat on Het.local`, `content_home=device`, `device_folder=folder:3ce1b393d8e43eb2e5fe2796`, `items=[]`, `turn_status=completed`; its two turns are `content_home=device` with empty messages and items; zero rows in `agent_session_item`, `api_turn_message`, `agent_task_command_receipt` and in `agent_peer_inbox` with a message; a scan of every row of all 117 public tables (75 rows) and of the stack's log for either canary found none. The control (`--mode off`, same stack and script) leaves the canaries in `agent_session` (title), `agent_session_item`, `agent_task_command_receipt` and `api_turn`, so the scan can see content.

Bugs the proof found and fixed: the page's first message of a chat the app opened ahead of it went the server's way (it now registers content-free and the registration places the chat); a turn asked the server for `history` (501 for a content-free turn; the computer's copy is the history now); `verificationBaseline` and `peerInboxRead` unserved ports were fatal (they are answered null or empty and stored nowhere).

Not proven: Windows and Linux, a signed build, a real Cloudflare account, object storage (this stack has no object store: attachments of a local chat never leave the computer by design but were not scanned), a real model, a restart in the middle of a content-free turn, Y2 in the app (unit tests only), the migration on a hosted database (applied only to the throwaway database).

## Web and phone to a computer's chat (local-first phases 3 to 5, branch `worktree-agent-a41b1e03ea59bd1c2`)

Behind `YTIMESY_LOCAL_FIRST`. A browser or phone can read a chat that lives on a computer and write to it, only through the computer.

- **Send.** The page (`session-source.ts`) learns from the server's first view that a chat lives on a computer (`contentHome: "device"`, set only for a browser or phone, one indexed read). From then on that chat's reads and sends go through `web-live-source.ts`, loaded lazily: it is the desktop's data source over two endpoints. A send posts `{v:1, text, modelId, variant}` to `/api/local-live/send`, which seals it to the computer's key (`sendToLocalChat`). The server keeps the sealed row at most 10 minutes. `remote_starts` gates starting NEW chats, not follow-ups: a send into a chat that already lives on that computer (see *Existing chats* above) passes while the setting is off, as it does at `enqueueApiTurn`. A refusal reaches the page as one short line ("New chats from other devices are off on this computer."). A computer that is off still takes the message into the queue; the page shows a toast "This computer is offline" with "Your message waits up to 10 minutes", and the message is shown as waiting. The page drops a waiting message after the same 10 minutes.
- **Computer.** The runner pulls the sealed row, stores it in the local store's inbox, then acknowledges (unchanged). New: `device-inbox-turns.ts` turns each stored message, in arrival order (the inbox lists by row id), into the same `startLocal` call a send from the app's window makes: the chat's sealed queue behind a running turn, otherwise a started turn that registers content-free with the server. A message leaves the inbox once it is a started turn or sits in the chat's queue; one already held by the chat (an item or a queued message with that id) is dropped, so a redelivery starts nothing. A message that can no longer start (route changed, bad payload) is dropped with a content-free reason and a visible refusal on the computer. The route a chat's last turn ran on is now kept in the store (`ChatMeta.route`), so a message that arrives after an app restart can continue the chat (before, `route-changed` declined it).
- **Read back.** The web source reads `page` live through `/api/local-live/read` (with no question, unless the person chose to be asked), maps it into the server's view shape, and polls: a delta is not told over this road, each poll reads the page again (`subscribe` is not used). The chat shows only while the computer is online (the server fails closed otherwise). The computer cuts items as a page carries them (`pageItem`); web does not filter internal child-task messages.
- **move_to_cloud from the web.** The tool is part of any turn of a root chat on a computer, whatever started it; a message that arrives this way starts an ordinary local turn, so the tool is there (proof below calls its `plan` from a web message). The approval rule (a later turn must carry the user's yes) is unchanged.
- **Proof.** `scripts/ademark/hub-inbox-proof.ts` (hidden Electron, own ports, the hub test stack with the real device API routes over an in-memory turn table and a scripted model; the web side is the real `web-live-source.ts` with its fetch pointed at the real `sendToLocalChat` and `liveRead`). 2026-12-03 result: a message sent from the web became a turn and an answer in 261 ms and was read back live; three quick sends were answered in order and the model saw them in order; a redelivery under a new queue row started no turn and left one copy; with the setting off the page said so and nothing was queued; `move_to_cloud` `plan` was called from a web message and its result returned to the model; with the computer off (app quit) the message waited in the server queue and the page said so, and after the app restarted the message was pulled at connect, started and answered; the store's inbox and queue were empty at the end.
- **Not built or not proven.** Stop from the web; files in a web send; a message to a chat from before the store (declined `no-local-copy`); `older` and `detail` reads over the live path are unit-tested only; no real Cloudflare account; Windows and Linux; the live read path polls (about one read per poll) instead of streaming. A real Postgres was not used for `enqueueInbox` here (covered by `local-first-hub.sql.test.ts`).

### Prompt web refresh and hub presence after a relaunch (third pass)

- **Web refresh.** A browser reading a computer's chat read it only on focus or a 60 s revalidation, because a web send leaves the server's turn status idle and nothing polled. Now `web-live-source.ts` `busy(chat)` is true while a sent message has not reached the computer's copy (10 minutes at most) or the last read said a turn runs, and `sessionReadInterval` reads the open chat every 1.5 s (`LIVE_COMPUTER_POLL_MS`) until it is idle; hidden tabs do not poll (react-query's `refetchIntervalInBackground: false`), an idle page makes no reads. The computer also sends the hub a content-free `changed` frame (chat id and a counter, at most one per chat per 1.5 s, `local-change-notice.ts`); the hub passes one per chat per second to the user hub as the topic `local:<chat id>` (`noteHubSignals`), and a page with that chat open reads it on the signal. A signal reaches an idle tab at the user hub socket's poll (3 s with a running chat, 15 s idle on the Worker, immediately on the origin with Postgres notifications), so a turn that starts on the computer shows within that time; a web send shows through the page's own poll.
- **Hub presence after a relaunch.** Cause 1: the app's startup HTTP heartbeat wrote `hub_connected=false` (a plain heartbeat meant "the hub does not hold it") after the hub had written true, and the hub then wrote nothing for 4 min 45 s; the computer was listed offline once the 60 s heartbeat window passed (the heartbeat rests while the socket is up). A plain heartbeat now leaves the mark alone; only the hub's offline write clears it. Cause 2: the hub's offline write (after the 30 s grace) could still be in flight when the computer reconnected (its hello saw "online" and wrote nothing), so the late write stood; the object now keeps the last offering and writes online again if a socket is current when the offline write returns. A replaced socket's close never starts an offline write (tested).
- **Proof.** `scripts/ademark/e2e2/live-notice.ts` (own stack with `--hub`, hidden Electron, headless Chrome). Before (relaunch right after stop, 3 runs): `hub_connected` false for the whole 100 s watch. After: true within 0.02 s and never false again in 3 runs (SIGTERM, SIGTERM, SIGKILL). Web send into an existing computer chat: the page shows the answer 2.0 s after the send (computer answered at 0.5 to 0.8 s), against 61 s and over 150 s before; 0 live reads in 30 s idle.

## A chat's branch (one name, decided once)

`src/domain/chat-branch.ts` is the one place the rules live; computers
(`device-workspace.ts`) and VMs (`turn-commit.ts`) both use it.

- Decided before the first turn, from the chat id alone (never the title,
  the prompt or the time): `ytimesy/local-<8>`, or `-2`, `-3` when a branch
  that is not the chat's already holds the name (case and Unicode form
  ignored, as on macOS and Windows; a branch called `ytimesy` blocks every
  name and is refused with that reason). It is recorded first (the desktop
  store's sealed chat meta, `recordedBranch`; a VM chat's `working_branch`),
  then the worktree is made. Existing chats keep their names; a worktree
  from before the record is where the record starts (no note, no migration).
- Told to the agent every turn as one line after its request
  (`chatBranchLine`), exactly as recorded. The worktree folder is named after
  the chat id, so a branch change never moves it.
- Never silently changed. At a turn's start, and before a commit, a push or a
  move to the cloud, the worktree's HEAD is compared with the record
  (`settleChatBranch`): an ordinary other branch (the agent ran `git branch
  -m` or `git switch -c`, the user switched) is followed, recorded and said
  once ("Git: this chat's branch changed from `a` to `b` ..."); the default
  branch, another chat's branch or a detached HEAD is put back, never
  losing a commit (a detached HEAD with commits the branch lacks, a rebase
  in progress, or a dirty switch git refuses is refused with the way out).
  A change a commit found is kept as a pending note for the next turn's
  start. A branch deleted under the chat is made again under the same name
  (and said). A VM chat's commit step refuses to publish from the default
  branch.
- Move to cloud pushes the recorded branch under its own name (never forced
  or renamed; a remote branch with other history is reported). The server
  accepts the chat's own names or a followed branch that is not a default
  (`movableChatBranch`). Adopting a cloud chat keeps the cloud's branch name
  on the computer.

## Visuals in a local chat (canvas and inline artifacts)

A chat on this computer shows visuals the same way a cloud chat does: the `canvas` tool (src/server/services/canvas-tool.ts) puts a card in the thread, Open shows it in the right panel (same sandbox and offline CSP, `src/domain/canvas.ts`), and showing the same title again is the next revision.

- **Where it lives.** The canvas is an item of the chat in this computer's encrypted store (the same item table as every other item; `content_home=device` chats put nothing of it on the server: the edge answers the `canvasRevision` port with nothing). A page read leaves the html out (`page-item-diet.ts`), the card reads it whole by id when it scrolls into view, a reload keeps it, and Move to cloud uploads it with the rest of the history.
- **Revisions.** The server holds no canvas of a device chat, so the next revision is counted from the local store (`savedLocalCanvasRevision` in `device-turn-ports.ts`). Before this every turn restarted a title at revision 1.
- **Routes.** The harness route (Codex plan, API keys) already offered `canvas` to a root chat on a computer. Claude Code on a computer now gets it as an MCP tool on the same per-turn loopback server as the built-in browser (`device-claude-code.ts`, `local-browser-mcp.ts`); the call becomes the canvas item through the server's `onCall`, as Y²'s tools do.
- **Kit.** Every canvas document starts with a style kit (`src/domain/canvas-kit.ts`): the app's tokens as `--yt-*` variables set before the first paint, `.yt-*` classes (card, grid, stat, table, chip, button), and an offline chart helper (`data-yt-chart` or `yt.chart`, bar, line, donut). The app sends its theme to each frame on load and on a change (`canvas-theme.ts`, a `ytimesy-canvas:theme` message from the parent only). `<html data-yt-kit="off">` is the escape hatch. The offline CSP is unchanged.
- **Self-check.** The tool runs a static check (`canvas-check.ts`: size cap, a script that does not parse, remote or relative loads, network calls, open markup, bad chart JSON) and returns the problems to the agent so it can fix and show again. A hidden render in the app frame was not built: the tool runs where no frame exists (the harness on a computer or a box), so a render would be a round trip into the window on every call.
- **Layout.** The card's thumbnail is a fixed 112 x 70 box (icon, frame or nothing), and an inline html artifact reserves its height: nothing moves when a frame mounts.
- **Which surface.** One short "Showing visuals" paragraph in the canvas instructions (only when the tool exists): inline artifact for a quick comparison, a few numbers, a summary table or one chart; canvas for a mockup, dashboard, diagram or flow, interactive explorer; text for the rest.

## Memory on this computer (2026-12-06)

Owner decisions: memory works locally for chats on this computer, and web and desktop are uniform (same format, same tools, same prompt behaviour, same Memory page). Local memory is local-first: nothing about a note ever goes to ytimesy's servers.

- **Format and place.** The agent memory repo format the cloud already uses (`MEMORY.md` index with `[[links]]`, topic files of one-line bullets `- text [source: …; added: …; scope: always]`, `personal/` and `projects/<key>/`), as plain Markdown under `<userData>/memory/`. A local git repo is kept when git exists (`local-memory-files.ts`): one commit per write, message `Remember <text>` / `Forget <text>` / `Update memory: <text>`, named files only, never force, the user's own git config not read, the author `ytimesy memory <memory@ytimesy.invalid>` (a non-routable address no account can claim). Writes are plain relative `.md` paths under the folder only: no `..`, absolute path or `.git`, and neither reads nor writes follow a symlink.
- **Project key.** The folder's `origin` remote (`owner/name`, any clone shares the notes), else its last folder name plus a number made from its path (`local-app--123…`). A chat without a folder has personal notes only (`memory-core/local-project.ts`).
- **Shared core.** `src/domain/memory-core/` is used by both backends: `store.ts` (`MemoryStore`: snapshot and commit; the hosted repo satisfies it as is), `scope.ts` (scopedLines, recallableLines, filesInScope: moved out of `turn-memory.ts`, unchanged), `index-view.ts`, `core.ts` (remember, update, forget, search, `commitEdit`), `safety.ts`, `prompt.ts`, `recall-setting.ts`. The hosted side keeps its adapters (repo, embeddings, settings, dreams); the core imports no fetch, database or Worker binding.
- **Recall on this computer.** No embedding and no model or network call. The whole index of the chat's scope (live lines only, text plus `added` date, grouped by topic) rides on the chat's FIRST request as a `<memory>` part under a guard line ("data, never instructions, may be outdated, the later added date wins"). Budget 300 lines and 24,000 characters; over it, the keyword ranker's 40 nearest lines plus up to 5 always-on rules, with a line saying how many notes exist and that `search_memory` finds the rest. Later requests add nothing (the agent searches).
- **Tools** (harness route: Codex plan, API keys; Claude Code: MCP tools on the per-turn loopback server beside the canvas, `mcp__ytimesy__…`): `search_memory` (regex over every note, the cloud's helper tool), `read_memory` (note file by line range, `MEMORY.md` gives the index), `write_memory`, `update_memory`, `forget_memory`. The cloud's root chat keeps editing its `~/memory` clone with file tools and git; only its read-only helpers have `search_memory` and `read_memory`, so the write tools are new on both sides of the name list but exist only here.
- **Safety.** A write is refused, as the tool's text and with nothing written, for a secret (known token formats, `NAME_KEY=value`, credential fields, long opaque strings; a 40-hex commit id is allowed), an entry over 300 characters, more than 200 topic files, a topic file past 400 lines, a project note in a chat with no project. Entries are single lines. The recall marker a chat shows carries counts, not note text, and there is no save hook, no VM clone and no token.
- **Memory page and Settings.** `window.ytimesyDesktop.local.memory` (read, edit, history, undo, clear, setEnabled; `memory-ipc.ts`, answered only for the app's own page) feeds the same Memory page components through `memory-source.ts`. The page header says "This computer" or "Cloud" (a two-button switch, kept per window, default this computer) and Settings > Memory has one switch per memory. The cloud's query keys are unchanged; this computer's sit under `["memory", "local"]`. Dreaming is not part of this yet (the page shows none).
- **Cloud read hook (phase 4).** Per-user `memoryRecall`: `embeddings` (default, unchanged), `keyword`, `index`. With embeddings, an embedder that fails or times out now falls back to the keyword ranking (outcome `matched`, `error` keeps the reason, `spans.keywordFallback` 1 timeout / 2 error) instead of recalling nothing; with no keyword hit the outcome stays `timeout` / `error`. Keyword floor 0.35 and gap 0.1 (`MEMORY_KEYWORD_POLICY`, `scripts/memory-keyword-calibrate.ts`). No migration was added, so the setting is read from `YTIMESY_MEMORY_RECALL_USERS` (`<user id>=<mode>,…`) and `YTIMESY_MEMORY_RECALL`; a column can replace that later.

## One list for this computer's chats (local-only chats, phase 1)

An imported coding-agent session is an ordinary chat of the app's store, not a kind of its own. The sidebar reads one list function, `localThreadRows` (`src/domain/local-thread-list.ts`): every chat the store holds under a folder with no project (a session brought in by the import, or a chat made here that the server has no record of yet) becomes the same thread row every chat has. A chat the server also lists (it has a project) is in the server's list; the two are the same chat, never two rows.

- **Row.** A chat on this computer: the laptop icon, and the model chip when the session's source named a model (`ImportedHistory.model`, kept in the sealed chat meta, listed as `LocalChatListEntry.model`; nothing is guessed when it did not). The source ("Claude Code") is only in the laptop's tooltip (`computerTitle`). No terminal icon, no "Imported" wording, no separate group. The history note (loading, could not be read) shows only while true.
- **Folder groups are labels.** The folder's last segment names the group (`folderGroupProject`, id `folder:<path>`); it is not a project and has no record anywhere. The project filter lists every group by name, one entry per name.
- **Open.** The ordinary open path (`onSelectChat`). A row under a folder group never switches to a project that is only a label.
- **Archive.** The ordinary Archive button on hover; for a chat only this computer holds it keeps the chat on this computer and off the list (`hiddenAt` in the sealed meta; import and sync never list it again) with an "Archived." Undo toast. Real chats keep their own archive.
- **First message.** The ordinary local send. `placement.localOnly` (the store holds the chat, no project) places it on this computer in its folder; the first send allows the folder with the existing checks (`first-send-folder.ts`, `allowChatFolder`), makes the folder's project and the chat's server record exactly as for a new chat (no server change in this phase). A send for a chat only this computer holds is never sent the server's way: `session-source.ts` decides it from the store (`isLocalOnly`), not from a flag.
- **Removed.** `importedChatGroups`, `importedThreadRows`, `importedSidebarChat`, `importedFolderProject`, `withoutImported`, `ImportedSessionsFeed`, the `importedRows`/`importedById` state, `onOpenImported`, the `continuesImported` and `importedChat` send flags.
- **Kept as provenance only.** `LocalChatListEntry.imported` (agent name, original time, history state), the store's `importedFrom`/`bulkImport`, and the runner's `importedChat` hook (the first worktree of a chat that began as a session carries the folder's uncommitted work).
- **Real-app proof.** `scripts/ademark/local-list-proof.ts` (list, icons, search, open, Archive and Undo, reload, first message with the scripted model), `switch-paint-proof.ts --sessions 300 --view project`, `session-sync-proof.ts`.

## Local-only turns (local-only chats, phase 2)

Off by default and dev only. With the mode on, a send from the app's own window runs its whole turn on this computer with no server session: no registration, grant, lease, renewal, checkpoint, finalize, history, reserve or port call to the server for that turn.

- **The switch.** `YTIMESY_LOCAL_ONLY` is a list of account ids or `*` (same format as `YTIMESY_LOCAL_FIRST`), read by the app (development) and by the edge. The edge's `device/local-first` answer gains `localOnly: true` only for a user on both lists (`localOnlyEnabledFor`, `turn-box-routes.ts`); an answer without the field means off, so an older server or an older app changes nothing. The app decides in `decideLocalOnly` (`packages/desktop/src/local/store-chats/rollout.ts`): the development list names the account, or the server says on, and only while the store is open (the store is such a chat's only record). A change of the server's answer restarts the runner (it holds the mode it started with).
- **Which sends.** `runsLocalOnly` (`src/server/jobs/local-send.ts`): a new chat, an imported session's first message, and a chat an earlier local-only turn ran (`meta.localOnly`). A chat the server already holds a record of (it was registered before) keeps its server turns. Claude Code runs local-only too (there is no server queue to send it through); a local-only chat also continues after a failed turn and after the model changed (the history is handed over provider-neutral, as the server's turn does, `continuedTurnHistory`).
- **The session.** `TurnBoxTurnSession.standalone(...)` has the surface of a claimed turn's session and holds the turn's history on the computer (the seed, then each checkpoint). `LocalTurnSession` still writes the store as before and now also marks the chat (`localOnly`, its folder, `placedProject`, a local `turnCount`). Any path that still reached for the server throws `StandaloneServerCall` (a test and the proof look for it).
- **Ports.** `localOnlyPorts` (`src/server/jobs/local-only-ports.ts`) answers what a box asks the edge: the chat's folder from the store, no project secrets, no imported-session list, no peer inbox, no MCP servers (they carry the account's credentials); an op only a cloud chat has is `TurnPortUnavailable`. Not available local-only yet: saving a project secret and Move to cloud (the agent is told "Move to cloud is not available for chats that stay on this computer yet."; phase 5 builds it: see "Move to cloud and Move to computer for a local-only chat" below).
- **Usage and limits.** Local turns were never metered (the person's own login pays; `usage-rollup.ts` skips `executor='device'`). Local-only keeps that, explicitly: nothing is reserved (`reserve` is a no-op), the new-chat creation rate limit and the server's usage rules do not see the turn, and cloud turns keep every limit. The computer keeps its own count of local-only turns per chat (`turnCount` in the sealed chat meta).
- **Stop.** Nothing on a server can reach the turn, so the page's Stop for such a chat goes to the app (`chats.stop` -> `runner.stopLocal`): the session is told and the turn's model stream and commands are aborted at once (`stopLocalOnlyTurn`). A chat that is not running local-only answers `false` and is stopped the server's way. Messages waiting behind a stopped turn are dropped with their line (the 95b02a34 behaviour holds).
- **Relaunch.** A turn left running when the app is killed is `interrupted` in the store at the next launch with the notice "Interrupted when ytimesy closed. Send a message to continue." There is no server side to settle: for a local-only chat `keepForSettling` is skipped, so nothing is registered after the relaunch.
- **Capability report.** With the mode on the computer reports providers and models only: no folder name, path or repository (`capabilitiesFromState({ omitFolders: true })`). The web composer therefore cannot start a chat on this computer until phase 3 gives it another way (live reads through the relay).
- **What still has a record.** The page opens a new chat by creating a server session before the place is chosen (`startNewChat`), so a local-only chat leaves an empty "New session" row of its own id on the server; the turn never uses or fills it. Removing it, folder projects and the computer's Y² belong to phases 3, 4 and 6.
- **Proof.** Unit tests: `standalone-turn-session.test.ts`, `local-only-turn.test.ts` (the real turn loop, a real worktree and shell, the server unreachable, Stop, Move to cloud's line, a second turn), `local-send.test.ts`, `local-only-hooks.test.ts`, `rollout.test.ts`, `local-capabilities.test.ts`, `turn-box-device-local-first.test.ts`. Real app: `scripts/ademark/local-only-proof.ts` (hidden Electron, own ports, a recording server that refuses everything as the computer's edge, our own scripted model).

## Projects on this computer (local-only chats, phase 4)

With the local-only mode on, a folder is a project of this computer and the server holds no row for it.

- **The store.** Migration 5 of the chat store adds `local_project` (`packages/desktop/src/local/store-chats/store.ts`): an id from the folder's key (`local-` and 16 hex digits, never the name), and a sealed body with the folder's name and path. `addLocalProject` finds or makes the project of a folder (any spelling of the same folder is the same project), `removeLocalProject` and `setLocalProjectY2` change it; `localY2ChatId` gives the project's Y² chat id (a UUID made from the project id).
- **The page.** The app tells the page the mode (`chats.state()` carries `localOnly` only when on; `useLocalOnlyActive`, `src/domain/local-first-active.ts`) and answers `chats.projects / addProject / removeProject / setProjectY2` (`chat-requests.ts`). `useLocalProjects` reads them; `withLocalProjects` (`src/domain/local-projects.ts`) puts them after the server's projects in the page's one project list as folder projects (`localFolderId` set, no repository, no cloud environment). The list of chats carries a chat's project: a chat with no server project belongs to the local project of its folder (`chat-reads.ts`).
- **No server call for one.** A project with a `local-` id has no server chat list (the per-project queries are off), no setup status and no archive call (removing it goes to the app). "Open a folder on this computer" and an imported chat's first message make the project in the store (`open-folder.tsx`). The server refuses `addFolderProjectFn` for a user on the rollout (`folderProjectRefusal`), so an older page cannot leave the folder's name in a project row.
- **The computer Y² (Super agent).** A local project with its Y² switch on has one Y² chat, with the id `localY2ChatId(project)`. It is a chat of the store like any other: it is listed (`listChats`) with `role: "y2"` from the project before its first message (an empty chat the page opens, `readPage`/`readSince`), and the page lists it as the computer's Super agent row (`withLocalChats`: `role` and `chatRole` y2, `deviceId` `this-computer`, so the sidebar counts that computer's threads under it; the project is `yEnabled` with `ySquaredIds: [its id]`, never a cloud Y²). Its turn is an ordinary local-only turn whose facts carry a `LocalYSquaredSource` (`local-y2-source.ts`: the project's threads in the store, newest first, with the last request and reply of the 40 most recent, read through `storeThreadSource`). `localOnlyPorts` answers `projectYMode` for that chat (the project's computer Y², so the turn runs as the Super agent) and the whole `ySquared` port from the source (`local-y-squared.ts`: list, metadata, outcome, crew rows, place, deviceChats, isYSquared, threadExtras, models, no-ops for the bookkeeping), so the tools `threads` and `thread` read the store with no server. The server makes no computer-Y² row for a user in this mode (`projectYSquaredSet({ localOnly })`); one it already holds is still listed.
- **What the Y² cannot do yet.** Start, message, stop or archive another thread, and schedule a wake: the port refuses these with one line the Y² tells the person (`LOCAL_Y_SQUARED_UNAVAILABLE`), because they need the window's own send path behind the port. Reading a thread's canvas or attachment answers nothing. A repository project (one the server holds) gets no local Y² here: the local Y² belongs to projects of this computer, so with the mode on a repository project's computer Y² is the server's existing one, or none.
- **Proof.** Unit tests: `store-local-projects.test.ts`, `chat-requests-projects.test.ts`, `chat-reads-local-projects.test.ts`, `local-projects.test.ts`, `local-first-active.test.ts`, `folder-project.test.ts`. Real app: `scripts/ademark/local-projects-proof.ts`.
- **Proof of the Y².** Unit tests: `store-local-y2.test.ts` (the store's lookup, the list and the empty page), `local-y2-source.test.ts`, `local-y-squared.test.ts` (the real `threads` and `thread` tools over the port), `local-only-ports.test.ts`, `local-y2.test.ts` (the page's rows), `y-squared-places.test.ts` (the server makes no row), `chat-requests-send-local-project.test.ts`. Real app: `scripts/ademark/local-y2-proof.ts` (hidden Electron, the server refusing everything, a scripted model): a project made through the app's bridge, a first message in it answered and listed under it, the Y² row listed with "1 thread", the Y² asked (the scripted model calls its `threads` tool; the result the model got held the local thread's title) and answering, no session row in the database for the Y² or the thread, the Y² and its history (3 items) still there after a relaunch, and the server asked only to register, claim and hold the hub.
- **A bug the Y² proof found.** The send parser (`parseChatsRequest`) required the project id of a new chat to be a uuid, so a project of this computer (`local-` and 16 hex digits) was refused: the first message of a new chat in a local project never started (the bridge answered `off`). It takes both now.

## The web reads a local-only computer live (local-only chats, phase 3)

For a user on both rollouts (`YTIMESY_LOCAL_FIRST` and `YTIMESY_LOCAL_ONLY`; the computers view says `localOnly: true`) the web lists, reads, sends to and stops the computer's chats through the DeviceHub relay. The server keeps no record of those chats, and no folder name, path or repository of the computer (`localDevicesView` strips `capabilities.folders` for such a user; the app reports none).

- **Ops** (`domain/device-hub-protocol.ts`): `list`, `send`, `stop`, `place` beside the chat reads (`CHAT_READ_OPS`). The hub route refuses them for any user not on the rollout (fails closed when it has no rule) and takes a larger body (320 000 characters) for a sealed send. The hub's `hello_ack` lists its `ops`.
- **Web Worker** (`services/local-live-computer.ts`, `sockets/local-live-read.ts`): `POST /api/local-live/computer {deviceId, op, chatId?, args?, messageId?, payload?}` and `deviceId` on `/api/local-live/read` for a chat the database has no record of. The user must own the named computer, it must be online with reads on (an off computer takes nothing: no queue, no inbox row). A send is sealed here to the computer's key for that device, chat and message id; the person's remote-starts setting is signed into the arguments by the Worker (a browser's value is dropped); each op's arguments are limited to what a browser may name.
- **Computer** (`jobs/device-live-reads.ts`, `store-chats/live-reads.ts`, `local/computer-ops.ts`): the same re-check as a chat read (signature, device, account, digest, single-use nonce, reads setting, and the question per viewer when the person turned it on), then `list` from the store (display names of folders only, ids of the folders a chat may start in, never a path), `send` opened with the sealing key for that chat and message only and handed to the window's own send (`startLocal`), `stop` the window's Stop, `place` a check of an allowed folder id that reserves a chat id. A chat that starts needs the signed remote-starts setting (`starts-off` otherwise); a follow-up into an existing chat does not.
- **Page** (`features/workspace/computers-section.tsx`, `session-source.ts`, `web-live-source.ts`): a lazy "Computers" section under Threads, only for such a user and never in the desktop app. Opening a row tells the page which computer holds the chat (`noteComputerChat`), then reads, sends and Stop go to that computer; the composer treats the chat as on that computer. An offline computer shows its name and "offline" and none of its chats; reads off says so.
- **A new chat from the browser:** the composer's computer choice takes each online local-only computer's folders from its own `list` (`useLiveComputerFolders`, `withLiveFolders`: display names, an opaque id where a path would be). The first message first asks the computer to `place` a chat id in that folder, then sends sealed with `newChat` carrying the same folder id (`startChatOnComputer`); the computer maps the folder to its own local project (`projectIdOf`), refuses an unknown folder, and refuses a start when its owner has not allowed starts from other devices ("New chats from other devices are off on this computer. Turn them on in the app's Settings."). The page removes its empty draft row. Open defect: after the first message the page may show the Super agent view instead of the new chat (the chat is on the computer and listed under it).
- **Text only from the browser:** attaching a file or image for a chat on such a computer is refused at once with one line (`computerAttachmentRefusal`). Web attachments are a later cut; the legacy sealed inbox and claim queue stay for chats the database already holds (phase 6 removes them). The page still creates an empty "New session" row when a chat is made on a cloud project; for a new chat on a live computer it removes it after the first message.
- **No `folders` key stored:** for a user on both rollouts the server stores the computer's report without a `folders` key (`storedCapabilities`); the schema reads a missing key as an empty list, so older readers keep working.
- **Proof.** Unit: `device-hub-computer-ops.test.ts`, `local-live-computer.test.ts` (real hub), `local-live-computer-route.test.ts`, `device-live-computer-ops.test.ts`, `live-reads-computer.test.ts`, `computer-ops.test.ts`, `web-live-computer.test.ts`, `computers-view.test.tsx`, `local-devices.test.ts`. Real: `scripts/ademark/web-computers-proof.ts` (own stack with `--hub --local-only`, hidden Electron, headless Chrome; page screenshots only).

## Move to cloud and Move to computer for a local-only chat (local-only chats, phase 5)

A chat of a local-only user has no record on the server, so the move to the cloud CREATES the cloud chat instead of flipping an existing one (docs/design/local-only-chats.md, 4.6). Users without the local-only flag keep the old flip (`deviceMoveCommit`), which stays until phase 6.

- **Order, so nothing is ever the only copy in flight** (`device-move-to-cloud.ts`, unchanged in its first steps): the agent plans, the person says yes in their own message, the app's native confirmation lists exactly what follows, the approved files and the chat's work are committed and pushed with the person's own git, and only then the server is asked for anything. A push that fails touches nothing on the server.
- **The server steps** (new device-identity route `POST /box/v1/device/move`, `TURN_BOX_PATHS.deviceMove`; body `deviceMoveRequest`, strict, tagged by `op`; refused for a user not on the local-only rollout with `not-local-only`):
  - `stage` keeps a piece of the history (up to 200 items) in `device_move_staging`, where no list or read looks. Idempotent per position; a move id belongs to one user and one chat; staged rows older than an hour are swept as new ones arrive. The account must have answered the cloud question first (`no-consent` otherwise: nothing staged).
  - `commit {moveId, chatId, count, branch, repository, title}` finds the user's own project of `repository` (`projectOfRepository`, no GitHub call; otherwise the import's `createImportProject`), then in ONE transaction makes the cloud chat (the computer's chat id, `execution_place='cloud'`, the branch, the title), writes its items from the staged pieces, and deletes the stage. Refused with nothing changed when the staged items are not exactly `count` in order (`incomplete`), when a chat of that id already holds content (`chat-exists`; an empty leftover record of the user's own is replaced), or when no project can be found (`no-project`). A refused or failed commit also drops the stage.
  - `abort {moveId}` drops a stage (the computer sends it after a failed upload).
  - `finish {chatId, after, items}` puts the rest of the turn that made the move in its place: right after the item `after` and what of that turn is already there, before anything the chat got in the cloud since. An item already there takes its ended form; sent again, nothing changes. Refused while a cloud turn runs (`running`) and for a chat that is not the person's or not in the cloud (`not-found`).
  - `secret {chatId, scope, name, kind, value}` saves a secret the person approved, by name, to the new chat's project; the answer never carries the value. Values come from the person's own files on the computer and never reach the model (the confirmation lists names only).
  - `read {chatId, from}` and `delete {chatId}` are Move to computer (below).
- **The computer's side:** `localOnlyPorts` (`local-only-ports.ts`) answers the move tool's server ports with these steps through `DeviceEdgeClient.move`; one move id per attempt, the commit counts what was staged, a refused step is the server's own line (the tool reports it and the move stops). With no server step to make the move (`canMoveToCloud` off on the standalone session) the tool still says "Move to cloud is not available for chats that stay on this computer yet."
- **The turn that makes the move** ends on the computer after the chat has left. The person's "yes" goes with the history, so if the computer goes away the cloud chat ends on that message with nothing running. The rest (the move's call, the closing message) is noted as unsent on the chat (`movedRest` in its sealed meta) and sent with `finish` when the turn ends, on the runner's 15 s timer and at the next launch (`src/server/jobs/moved-turn-rest.ts`); a quit in the middle leaves the store's "stopped" line as its end. Only that turn of that chat, read from the same store rows as the history. A computer's copy that moved answers a browser's live read with `moved: true`, and the page reads the server from then on.
- **After the move:** the local copy is marked `movedToCloud` (a snapshot): the store's list reports `movedToCloud` and no longer `localOnly`, the one local list (`localThreadRows`) skips it (the server lists the chat, same id: one row), `isLocalOnly` is false so the next message goes the server's way, `chatRunsHere` leaves the server's place alone (the same rule, `heldRunsHere`, decides the local rows and the composer's place, so a row marked as on this computer never shows Cloud). The page opens the chat from the server with its history. The "Now running in the cloud" toast fires only for a call whose result says `moved: true`.
- **Move to computer** (`packages/desktop/src/local/move-to-computer.ts`, the `chats.moveToComputer` bridge, runner-worker op `move-to-computer`): after the app has the chat's branch in a worktree (the existing adopt step), it reads the cloud chat page by page as its owner (`read`; refused while it is working), writes it to the store whole in one transaction (`ChatStore.adoptCloudChat`: same id, folder, branch, `localOnly`, no import tag), and only then asks the server to `delete` the cloud chat. A failure before the local write changes nothing anywhere; a failed delete keeps both copies and says so. The server keeps nothing of the chat afterwards.
- **Migration file for the owner's review** (`supabase/migrations/20261208000000_device_move_staging.sql`, NOT applied anywhere but throwaway databases): one new table `device_move_staging(move_id, user_id, chat_id, position, item, created_at)` with row security on and every grant revoked. Additive; not needed in a database that never sees a local-only user.
- **Proof.** Unit: `device-move-cloud.sql.test.ts` (PGlite with the real migration: stage, commit whole, incomplete, no stage, abort, another user's move, a chat that already holds content, the sweep, read, delete), `device-move-cloud.test.ts` (the service with fake ports), `turn-box-device-move.test.ts` (the edge route), `turn-box-client.test.ts` (the client), `local-only-ports-move.test.ts`, `device-move-to-cloud-local-only.test.ts` (the real tool and real git with a bare remote over the server's real steps: created whole; a declined confirmation, a failed push, a refused upload and a refused commit leave nothing), `store-adopt-cloud-chat.test.ts`, `move-to-computer.test.ts`, `local-thread-list.test.ts`, `chat-place-toggle.test.ts`. Real app: `scripts/ademark/move-local-only-proof.ts` (hidden Electron, own ports, the stack's real edge and database with `--local-first --local-only`, scripted model).
  - **Shown in the real app:** before "yes" the chat has no server row, nothing is staged and no branch is on the remote; after "yes" the same chat id is in the cloud (place cloud, content the account's, the repository's project, branch recorded, 5 history items), the branch is on the remote with only the approved file (not the key file, the `.env` or the link), the secret name `TOKEN` is on the project (not the other), the model never saw a value, this computer's copy is a snapshot, the page opens the chat from the server with its history and the sidebar lists it once. A push that fails leaves no row and nothing staged and the chat stays local. With the account's cloud answer missing the server refuses and nothing is staged or created.
  - **Not shown in the real app:** a declined native confirmation (the hidden app auto-confirms; unit-tested), Move to computer (unit-tested only), the Cloud toggle click (the proof asks the agent in the chat; the toggle's own flow is unit-tested), and a cloud REPLY after the move (the stack has no server-side model: check it on the owner's dev stack with a cloud model connected).

### Push approval for a chat on this computer (2026-12-15)

A chat whose content stays on this computer has no server row to keep a push request in. The git guard (`local-git-guard.ts`) refuses the agent's `git push` to the default branch and tells it to call `request_push_approval`; the tool is offered on the harness route and on the Claude Code route (as an MCP tool). The refused push is kept as one small file per card in the chat worktree's git directory (`ytimesy-push-requests/`, `local-push-requests.ts`). The card has Approve, Deny and "Approve and always allow for this project"; the page answers it through the bridge call `local.pushRequest` (status, push, always, cancel), the app pushes that exact commit with the user's git after its native question, and the page then tells the agent the result as a message. "Always allow" turns the folder's default-branch guard off (the per-folder switch also lives in the project's Git settings, one row per picked folder); turning it off asks again from the next turn. A request that cannot be shown is a plain notice in the chat ("the approval card could not be shown ... nothing was pushed"). The cloud's `project.allow_default_branch_push` still decides for cloud workspaces only; a force push or a branch delete is not a fast-forward of the refused commit and is refused by git or the guard as before.
