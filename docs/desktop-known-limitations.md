# Desktop app: known limitations

What does not work yet or is not proven, as of branch `desktop-try` (66589306),
2026-11-30. Each line names where it comes from. "Not verified" means no one
has run it on the real system; it is not a claim that it fails.

## Releases and updates

- **Builds are unsigned until you add signing secrets.** macOS needs right-click > Open the first time and **cannot auto-update** (macOS installs only signed updates; `packages/desktop/electron-builder.yml`, [desktop-release.md](desktop-release.md)). Windows shows SmartScreen. Signing secrets: [desktop-release.md](desktop-release.md#signing-and-notarization-credentials-only-you-can-add).
- **Notarization wiring is unconfirmed.** The workflow passes `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`; a comment in `electron-builder.yml` names `APPLE_API_KEY*` instead. No signed build has been made.
- **Windows signing may not be possible with an exportable `.pfx`.** New certificates come on hardware or cloud HSMs; Azure Trusted Signing is not wired.
- **The live workflow does not draft or promote releases.** `.github/workflows/desktop.yml` builds artifacts only; the draft-release and promote workflow is parked in `packages/desktop/ci/desktop.yml` until copied over by someone with workflow-push rights.
- **No release or tag exists yet** (`git tag` shows no `desktop-v*`), so the update feeds `desktop-stable` and `desktop-beta` do not exist; the first `promote` creates them. The auto-update path has been exercised only on Linux AppImage in the harness (`harness/update-serve.mts`).
- **Updates install when the app quits**, not immediately; the app asks before quitting while a local chat runs.
- `.deb` installs do not self-update; they update through the package.

## Systems

- **Windows and Linux are not verified on real machines.** Linux runs the end-to-end harnesses in CI (`xvfb`). Windows has unit tests for Git Bash and the tmux stand-in (`local-windows.test.ts`, run on a Windows runner by the workflow) but no one has done the manual check on a real PC. Windows **arm64** is built (`electron-builder.yml`) and never run.
- **macOS has no manual check on a packaged build** either in this repository's records; the harnesses run on Linux.
- **Linux without a keyring** saves model keys obfuscated, not encrypted; Settings says so (`local-devices-settings.tsx`). A Linux desktop without a tray shows only the window and menu (`main.ts`).
- Closing the window keeps the app (and local chats) running in the tray on **Windows and Linux** only; on macOS the app stays in the Dock per the OS's usual rule (`hidesOnClose` in `main.ts` excludes `darwin`).
- Windows needs **Git for Windows** (Git Bash) for local chats; there is no tmux there, so a stand-in is used (`local-tmux-shim.ts`).

## Model logins on this computer

- **The Grok CLI's login cannot be reused.** Settings lists the CLI but says "a Grok login cannot be reused yet. Add an xAI key." (`src/domain/local-logins-view.ts`). Only an xAI API key works. An `XAI_API_KEY` in the app's environment can be adopted with "Use it".
- **Reusing the Codex CLI login copies its tokens into the app's keychain entry.** After that, both the CLI and the app hold the same ChatGPT refresh token. If the provider rotates refresh tokens on use, one of them can be signed out by the other. This follows from how the login is copied (`adoptCodexCliLogin`); behaviour against the live provider is not verified. Signing in from the app (device-code flow) gives it its own login instead.
- **Claude Code runs through the user's own `claude` CLI** and its own login; the app does not sign in to it. If the CLI is not installed, the provider is not offered (`host.ts`).
- Whether a provider's terms allow a subscription login to be used this way is for the owner to decide; the app does not check it.
- Failover between models is off for local chats, as on turn runner boxes.

## Local chats

- **Move to cloud** pushes the chat's branch to the repository's `origin` with the user's own git credentials, so it needs a remote the user can push to; there is no check that the remote is the ytimesy project's GitHub repository (`pushChatBranch` in `src/server/jobs/device-workspace.ts`). A repository with no remote, no push rights or a rejected push fails with git's message. The button shows only in the app **on the computer the chat runs on** ("Open this chat on the computer it runs on."). Not verified: a repository whose remote is not on GitHub.
- **A project folder that is not a Git repository is set up on the first send** (`git init` and one first commit; a large folder waits for the message `confirm git setup`; the home folder and the file system root are refused). Each chat works in a worktree at `<repo>/../.ytimesy-worktrees/<name>-<chat>` on a `ytimesy/local-...` branch. The user's own checkout is not touched.
- **The app must be running, signed in, paired, awake and online** for a local chat to run (the computer connects out to the edge; `docs/local-execution.md`). A closed laptop or quit app means the turn waits.
- **Starting from another browser** works only for the user's own computer that has reported itself online within 60 seconds and offers that folder and model; a key or folder added a moment ago can be refused for a few seconds until the next heartbeat.
- **The device identity lasts 30 days** and is renewed while the app is open. A computer that stays closed longer must be turned on again in Settings (inferred from the renewal code; not tested past expiry).
- **Cloud-only features:** the cloud Desktop, published previews and VM forks are not available in a local chat; its helpers run on the same computer and the same model and key (no cloud role models).
- **Local history is not mirrored on the computer**; reading a chat offline is not possible (decision still open in `docs/local-execution.md`).
- Pairing and unpairing replace the runner (a replaced runner finishes its turns first).
- The feature is **gated per account** by `YTIMESY_LOCAL_DEVICES`; until it is set for a user, Settings says "Local chats are not available for your account yet." How the variable reaches production is an open blocker in [desktop-launch-checklist.md](desktop-launch-checklist.md) (B1).

## Privacy and analytics

- **Local chats are private from analytics and training, not from ytimesy's servers.** Their transcript is saved in the account's history, and the folder paths (`agent_session.device_folder`, `local_device.capabilities`) are stored. Diagnostics and analytics events carry no paths; the account database does. A "nothing leaves this computer" claim would be false and must not be made (see [desktop-legal-proposal.md](desktop-legal-proposal.md)).
- The app's web pages still send page views (path only, project pages collapsed), web vitals and client/OS/version fields for any chat, under the user's analytics choice (`docs/local-execution.md`, "Not covered").
- Server error text is redacted for home-folder paths only (`redactErrorText`); other personal text inside an error message is not recognised.
- Never training data: a chat placed on a computer, or that ever ran a turn there.

## Product

- Local chats make no ytimesy model requests, but they do make edge requests (checkpoint, progress socket). Whether they count against the per-user 5-hour and weekly allowances is not verified.
- A web or edge rollback does not undo migrations (additive; no rollback files exist).

## Y² (the Super agent) and local chats

Y² is a cloud chat with a cloud model; it does not run on a computer. What is done and what is not (2026-12-01, tests only, no real Mac run):

- **Done:** a chat that is on a computer, or ever ran a turn there, reaches Y² as title, state and what it waits on only. Its replies, requests, questions, pull request, canvases and failure text are dropped when the crew is told (`noteCrewThread`) and again when Y² reads (`threads`, `thread`, `read_canvas`, `show_canvas`, `reuse_candidates`). A failed lookup hides the words. A cloud thread cannot read a local thread's reply through `read_thread`, and a local thread cannot message a cloud thread.
- **Done:** a helper or side chat whose lead is on a computer is refused in the cloud for any model (last gate in `enqueueApiTurn`); its model is the lead's, never a role model. Y²'s own chat never takes a `local/` model from the newest thread.
- **Not done:** Y² cannot run on a computer with a local model, so a person with only local models and no connected cloud model has no working Y² (its wakes stay dormant: "no model").
- **Not done:** `start_thread` from Y² makes a cloud thread with a cloud model; it cannot start a thread on a computer, so no worktree is made for it. `message_thread` into a local thread works (cloud text going to the computer), but Y² cannot choose a local model for it.
- **Done:** a fork of a chat on a computer ("edit from here") follows its source: same computer and folder, local models only, private and withdrawn from training, no VM copy (`forkPlacement`). Its own worktree and branch are made at its first turn, from the folder's HEAD, like any local chat; an offline computer just makes the turn wait. The composer shows only that computer's models, and the last gate in `enqueueApiTurn` refuses any cloud model in it. A fork is refused (never made in the cloud) when the source sits in the cloud but once ran a turn on a computer, or when its computer was removed.
- **Not done:** a stored crew row noted before this change may still hold a local chat's words in the database (never shown to Y²; no cleanup run).
