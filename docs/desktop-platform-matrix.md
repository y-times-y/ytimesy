# Desktop app: Windows and Linux platform matrix

What differs on Windows (win32) and Linux from the macOS build, found by
reading `packages/desktop` (2026-12-05, branch `desktop-platforms`). Each row
says what the risk is, what the code does, and its status:

- **Fixed**: changed in this branch, with a test.
- **Guarded**: already handled in code before this audit (a test or fallback exists).
- **Proven in CI**: the smoke test (`packages/desktop/smoke`) exercises it on a real runner.
- **Documented**: a limit that stays; the owner or a real machine decides.
- **Unverified**: not provable without a real desktop (see the last section).

The proof for each OS is in [desktop-release.md](desktop-release.md) and the
workflow `.github/workflows/desktop.yml`; the Linux Docker check is described
at the end.

## Secrets and keychain

| Risk | Code | Status |
| --- | --- | --- |
| Linux with no keyring: Electron's `safeStorage` falls back to `basic_text` (a fixed key in Chromium), no better than plain text. | `src/local/keychain.ts` classifies the backend (`system` / `weak` / `none`); Settings shows "none" and says keys are obfuscated. **The chat store's data key is no longer wrapped under `basic_text`**: the wrap refuses and the recovery key is the only way in (`host.ts`, `keychainWrap`). Model keys and the device identity are still saved under it (with the warning), because refusing them would make local chats unusable on a Linux desktop with no keyring. | Fixed (store key), Guarded (model keys warn) |
| Windows DPAPI is per user and per machine: a copied profile cannot be opened. | `unseal` drops a value the keychain cannot open. | Guarded |
| `safeStorage.getSelectedStorageBackend()` exists on Linux only. | Called only when `process.platform === "linux"`. | Guarded |
| `--use-mock-keychain` (dev) is a macOS switch. | Only in unpackaged runs (`dev-hooks.ts`). | Guarded |

## Terminal tab (node-pty)

| Risk | Code | Status |
| --- | --- | --- |
| node-pty on Linux is compiled at install (needs python3, make, g++); no prebuilt binary. | `pnpm-workspace.yaml` allows its install script; the CI Linux job builds it. | Proven in CI |
| node-pty on Windows uses ConPTY (Windows 10 1809+); prebuilds for x64 and arm64 ship in the package. `npmRebuild: false` keeps them. | `terminal/pty.ts` loads it lazily and returns `null` when there is no binary, so the tab says so instead of crashing. | Proven in CI (x64); arm64 Unverified |
| `spawn-helper` lacks the executable bit (macOS/Linux prebuilds). | `after-pack.cjs` and `makeSpawnHelperExecutable`. | Guarded |
| The pty's native file must be outside the asar. | `asarUnpack: node_modules/node-pty/**`. | Proven in CI (packaged smoke) |
| Closing a terminal in the packaged Windows app: node-pty's conpty calls `child_process.fork`, which the app refuses (the `runAsNode` fuse is off), so close logged an unhandled rejection and skipped killing the shell's process tree. Found by the packaged smoke test. | `terminal/pty.ts` `windowsPtyOptions` asks for node-pty's bundled conpty (`useConptyDll`), which does not fork. | Fixed (see the run results below) |
| Windows opened cmd.exe: `COMSPEC` is set on every Windows computer, so the old code never reached PowerShell. | `terminal/shell.ts` now prefers Windows PowerShell under `%SystemRoot%`, then `COMSPEC`. Git Bash is not offered for the Terminal tab (it is used for the agent's commands). | Fixed |
| Linux shell is `$SHELL` or `/bin/bash`; a GUI-launched app may carry a minimal PATH. | `shell-path.ts` asks the login shell for its PATH once. | Guarded |
| A shell the pty cannot start (no file) must not hang the tab. | `terminal/manager.ts` reports the exit. | Guarded |

## Paths, files, git

| Risk | Code | Status |
| --- | --- | --- |
| Drive letters and separators in the picked-folder list: `C:\Code\App` vs `c:\code\app\` from the cloud. The list was compared by exact string, so a chat could be refused as "not picked". | `local/folder-key.ts`; `store.ts` (`allows`, `addFolder`, `setDefaultPushGuard`) compares Windows paths case-insensitively and without a trailing separator. | Fixed |
| macOS and Windows file systems are case-insensitive; Linux is not. | Windows compared as above; the macOS picker returns the real case and the chat stores it, so exact comparison is kept there. | Documented |
| Worktrees live at `<repo>/../.ytimesy-worktrees/<name>-<chat>`: long paths (260 characters, MAX_PATH) on Windows. | Git for Windows 2.x handles long paths with `core.longpaths`; ytimesy does not set it. Deep `node_modules` in a worktree can fail on a default Windows install. | Documented, Unverified |
| Symlinks and junctions: `chat-files.ts` resolves the real path and compares with `path.sep`. Creating a symlink on Windows needs developer mode or admin, so a repository with symlinks may check out as text files (`core.symlinks=false`). | Reads are bounded by `realpath`; on Windows `fs.realpathSync` (JS) does not normalize case, a possible false refusal, never a false allow. | Documented |
| CRLF: Git for Windows may set `core.autocrlf=true`; a file the agent writes with LF shows as modified on some setups. | Not changed by ytimesy; the user's git config applies. | Documented |
| Git for Windows missing. | `host.ts` reports `gitBash`; `shell-path.ts` finds it in `Program Files\Git\cmd` and `%LOCALAPPDATA%\Programs\Git`. Settings says what is missing. | Guarded |
| `/tmp/ytimesy-api-command-scopes` is a POSIX path (the agent's command scopes). On Windows the stand-in runs in Git Bash, where `/tmp` maps into the Git installation; `local-windows.test.ts` covers it. | `src/server/services/api-command-scope.ts` | Guarded (Windows CI job) |
| Commit attribution: the user's own git identity as author, ytimesy bot as committer. | `attributedCommit` reads `git config` through the same environment on every OS. | Proven in CI |
| Non-git folder: `git init` and a first commit on the first send. | `device-git-setup.test.ts` and the smoke test. | Proven in CI |
| `node:sqlite` (the chat store) needs Node 22.5+; Electron 45 ships Node 24. | The smoke test opens a database in the app's own Node and reopens it after a relaunch. | Proven in CI |

## Model CLIs and logins

| Risk | Code | Status |
| --- | --- | --- |
| npm's global installs on Windows are `.cmd` shims in `%APPDATA%\npm` (`claude.cmd`, `codex.cmd`); detection looked for `.exe` only, and Node refuses to start a `.cmd` directly. | `cli-tools/detect.ts`: finds `.cmd`, starts it through `cmd.exe /d /s /c` with one level of quoting and rejects unsafe arguments (`windowsLaunch`). | Fixed |
| Updating a CLI on Windows (`npm`, `brew`) looks for `npm.exe`; npm is `npm.cmd`. | `cli-tools/update.ts` `findTool`. | Documented (update is offered as a manual step when npm is not found) |
| Claude Code's native Windows install is `%USERPROFILE%\.local\bin\claude.exe`; the route runs the file `detect` found. | `searchFolders` lists `.local\bin`. Running the real `claude` CLI on Windows or Linux in a turn is not exercised. | Unverified |
| Logins: `~/.claude`, `~/.codex/auth.json`, `~/.grok/auth.json` are under `%USERPROFILE%` on Windows. `logins.ts` runs `codex --version` with `shell: true` on Windows (works for `.cmd`). | `homedir()` / `USERPROFILE` fallback. Grok on Windows has no verified login path. | Unverified |
| macOS-only search folders (`/Applications/*.app`, Homebrew). | Only added for `darwin` or listed as POSIX paths that do not exist elsewhere. | Guarded |

## Window, menu, tray

| Risk | Code | Status |
| --- | --- | --- |
| `hiddenInset` title bar, traffic lights, vibrancy and transparency are macOS only. | `main.ts` applies them on `darwin` only; Windows and Linux get a standard frame and `backgroundColor`. | Guarded |
| Window drag / zoom IPC and the drag-region CSS exist on macOS only (the page sets `data-desktop-platform`). | `preload.ts` and `window-drag.ts` expose them on `darwin` only; a native frame needs none. | Guarded |
| Menu bar: hidden on Windows and Linux (`autoHideMenuBar`), Alt shows it. No app menu role. | `buildMenu` | Guarded |
| Tray: Windows wants a 16 px icon, Linux depends on the desktop (GNOME removed tray icons without an extension). | `createTray` falls back to the window alone when `new Tray` throws; the icon is resized to 22 px. | Guarded; look on a real GNOME desktop Unverified |
| Closing the window keeps the app in the tray on Windows and Linux; with no tray the app would quit with the last window and stop local chats. | `hidesOnClose` requires a tray. | Guarded |
| Notifications on Windows need an AppUserModelID equal to the installer's `appId`, or the toast shows a wrong name and may not appear. | `main.ts` calls `app.setAppUserModelId("com.ytimesy.desktop")` on win32 (`platform-config.test.ts` keeps it equal to electron-builder's `appId`). | Fixed |
| Taskbar attention: `flashFrame` on Windows and Linux, Dock badge on macOS. | `markAttention` | Guarded |
| File reveal / open in folder: `shell.showItemInFolder` and `openPath` work on all three; Linux needs a file manager registered through xdg. | `reveal.ts` computes the path from a picked folder, never from the page. | Guarded; Linux file manager Unverified |
| Linux sandbox: Ubuntu 23.10+ blocks unprivileged user namespaces, so an AppImage's `chrome-sandbox` fails ("SUID sandbox helper binary was found, but is not configured correctly"). The `.deb` installs `chrome-sandbox` setuid; an AppImage does not. | Not worked around: `--no-sandbox` would turn off the renderer sandbox the security lints rely on. **Confirmed in CI** on `ubuntu-latest` (24.04, `kernel.apparmor_restrict_unprivileged_userns = 1`): the packaged app does not start with its sandbox on (`FATAL ... setuid_sandbox_host.cc: The SUID sandbox helper binary was found, but is not configured correctly`). The smoke test therefore passes `--no-sandbox` on Linux. | Confirmed, Documented, see "Open" below |

## Deep links and single instance

| Risk | Code | Status |
| --- | --- | --- |
| `ytimesy://` on Windows and Linux arrives in the second instance's `argv` (not `open-url`). | `main.ts`: `second-instance` finds the `ytimesy:` argument; a first start reads `process.argv`. `navigation.ts` `deepLinkTarget` accepts home and `/projects/...` only. | Proven in CI (second instance with a link) |
| Registration: NSIS writes the registry key at install; the `.deb` writes the MIME handler; an AppImage registers nothing without a desktop-integration helper. A development run registers itself with `setAsDefaultProtocolClient` and the entry script. | `electron-builder.yml` `protocols`; `main.ts` at start. | Documented (AppImage), Unverified (real browser launching a link) |
| Browser sign-in for GitHub and Google uses a loopback HTTP server (`browser-sign-in.ts`), not a `ytimesy://` callback, so it does not depend on the handler. | `DESKTOP_SIGN_IN_CALLBACK_PATH`. | Proven (unit tests, all OS) |
| Single-instance lock on Linux needs a writable `$XDG_RUNTIME_DIR` or the userData folder; in a container it is the userData folder. | `app.requestSingleInstanceLock()` | Proven in CI and in Docker |

## Updates and releases

| OS | Feed and format | Notes |
| --- | --- | --- |
| macOS | `latest-mac.yml`, an `arm64` and an `x64` `.zip` | Updates only when the app is signed and notarized. |
| Windows | `latest.yml`, NSIS `.exe` (x64 and arm64), per user, one click | Unsigned: SmartScreen warns; updates still install. |
| Linux | `latest-linux.yml`, AppImage (x64, arm64), `.deb` (x64) | `updatesEnabled` runs the updater only for an AppImage (`APPIMAGE` set); a `.deb` updates through its package manager. Needs no signing. |

Windows arm64 and Linux arm64 are built and never run (CI has no arm64
runners for them; the Docker check runs the Linux arm64 build of Electron).

## Signing, and what only the owner can supply

- **Windows Authenticode**: a certificate (`DESKTOP_WIN_CSC_LINK` base64 `.pfx`, `DESKTOP_WIN_CSC_KEY_PASSWORD`). New certificates are issued on hardware tokens or cloud HSMs (Azure Trusted Signing, DigiCert KeyLocker), which do not export a `.pfx`; wiring one needs the owner. Without it SmartScreen shows "Windows protected your PC" until the file has reputation. An EV certificate removes the warning at once.
- **Linux**: no signing needed. The AppImage needs FUSE 2 on the user's machine (or `--appimage-extract-and-run`).
- **macOS**: Developer ID and notarization secrets (unchanged, see [desktop-release.md](desktop-release.md)).

## Windows: the agent's bash tool does not run (found by the smoke test)

Every command the agent runs goes through a Python wrapper
(`src/server/services/api-command-scope.ts`, `RUN` and `COMMAND_STOP_SCRIPT`)
that uses `start_new_session`, `os.killpg`, `signal.SIGHUP` and `/proc` or `ps`
to scope and stop a process group. None of these exist in Windows Python, so on
Windows a turn reaches the model and the worktree but its `bash` tool call
fails ("Tool call failed: Unexpected end of JSON input"). The tmux stand-in
test (`src/server/jobs/local-windows.test.ts`) fails for the same family of
reasons (a started session never writes its file). The smoke test reports the
checks that need a command to run as `GAP` on Windows; the Terminal tab, the
git setup, pairing, the bridge, deep links, the store and quitting are checked
strictly. Fixing it needs a Windows variant of the wrapper (a Job Object or
`taskkill /T`, start-time fencing through the process creation time).

## Known test gaps

Files excluded per OS in the workflow, each failing for a reason found in CI:

- **Windows** (23 files, 109 tests at the first run): tests that write `#!/bin/sh` fixtures or assume `/tmp` and POSIX paths (`cli-tools/detect|update|latest`, `handoff`, `agent-sessions`, `chat-files*`, `reveal`, `logins`, `store-chats/*`, `shell-path`, `dev-recovery-dialogs`, `src/local-sessions/*`, `src/server/jobs/device-*` and `local-command-environment`). The code under them is not shown to be wrong: the tests are not ported. `detect.test.ts`'s new Windows shim tests are in the excluded file and ran only on macOS and Linux.
- **Linux runner** (2 files, 4 tests): `src/local-sessions/import-items.test.ts` (Cursor fixtures) and `packages/desktop/src/local/agent-sessions.test.ts` find no Cursor session on GitHub's `ubuntu-latest`; they pass in the Docker check and on macOS. Cause not found.

## Results (2026-12-06)

Run https://github.com/y-times-y/ytimesy/actions/runs/47605774139 (branch `desktop-platforms`), all three jobs green:

| OS | Tests | Smoke, sources | Smoke, packaged app |
| --- | --- | --- | --- |
| macOS (universal build) | 724 pass | 26/26 | 20/20 |
| Linux (ubuntu-latest) | 692 pass (2 files excluded) | 26/26 | 20/20 |
| Windows (windows-latest) | 454 pass (23 files excluded) | 22 pass, 4 GAP | 16 pass, 4 GAP (the bash tool) |

Also: the Linux arm64 smoke test passed 26/26 in Docker (Node 24, Xvfb, as root with `--no-sandbox`) before CI. The packaged smoke skips the relaunch and the in-process checks that need the main process (the fuses block it); the sources run covers them.

## What CI proves, and what it cannot

CI (GitHub-hosted `macos-latest`, `windows-latest`, `ubuntu-latest`, free for a
public repository) proves: the app builds and packages on each OS, its unit
tests pass, and a real Electron process (packaged and unpackaged) opens the app
origin from a stub server, exposes the bridge only on that origin, runs a real
shell through node-pty, runs a scripted-model chat in a git worktree and
commits on the chat's branch, sets git up in a plain folder, keeps its store
across a relaunch, receives a `ytimesy://` link in a second instance, and quits.

It cannot prove:

- Windows SmartScreen, the NSIS installer's interactive flow, an installed shortcut, a real browser launching a `ytimesy://` link, DPI scaling, the system tray appearance.
- Linux behaviour on real desktops: a real keyring (GNOME Keyring, KWallet) unlocking at login, the tray on GNOME, Wayland, the AppImage's FUSE and desktop integration, Ubuntu's sandbox restriction on an AppImage.
- Windows arm64 and the real `claude`, `codex`, `grok` CLIs on any OS.
- The auto-update install on Windows and Linux against a real published feed.

## Open

1. Ubuntu 24.04 and the AppImage sandbox: decide between shipping an AppArmor profile in the `.deb`, documenting `--no-sandbox` for AppImage users, or recommending the `.deb`.
2. Windows long paths: set `core.longpaths` for worktrees created by ytimesy, after a real test with a large repository.
3. Linux without a keyring: decide whether model keys should also refuse (today they are saved under the fixed key with a warning).
