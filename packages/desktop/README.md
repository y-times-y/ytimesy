# ytimesy for macOS, Windows and Linux

The ytimesy app on your computer. It is ytimesy.com in its own window, so
chats, Diff, Terminal, Desktop, Memory and settings look and work exactly as on
the web and improve with every update of the site. On top of that it can run
chats **on your own computer**, in your own folders, with your own model keys,
your ChatGPT plan or Claude Code.

## Install

Download the installer for your system from the
[latest desktop release](https://github.com/y-times-y/ytimesy/releases?q=desktop-v):

- **Mac**: `ytimesy-…-mac-arm64.dmg` for Apple silicon (M1 or newer),
  `ytimesy-…-mac-x64.dmg` for an Intel Mac. Open it and drag ytimesy to
  Applications. Versions up to 0.2.0-beta.10 have one `-mac-universal.dmg` for both.
- **Windows 10 or 11**: `ytimesy-…-windows-setup-x64.exe` (or `-arm64`). It
  installs for you only; no administrator password needed.
- **Linux**: `ytimesy-…-linux-x86_64.AppImage` (make it executable and open
  it), or `ytimesy-…-linux-amd64.deb` (`sudo apt install ./ytimesy-….deb`).

While the app is not yet signed: on a Mac, right-click the app › Open the
first time; on Windows, SmartScreen › More info › Run anyway.

## Sign in

Choose **Continue with GitHub** or **Continue with Google**: your browser opens
to sign in (with your saved passwords and passkeys), then sends you back to the
app. Or sign in with your email and password right in the window.

## Run chats on your computer

Open **Settings › This computer** (File › This Computer…). It is one page:

1. **Run chats here**: name this computer and press *Turn on* to connect it to
   your account (*Turn off* disconnects it).
2. **Models**: add a model key, sign in with your ChatGPT plan, or use Claude
   Code. A Codex CLI login already on this computer can be taken with *Use it*.
   A Grok CLI login cannot be reused; add an xAI key for Grok.
3. **Projects**: *Add project folder…* picks the Git folders chats may work in.
4. **What this computer needs** checks for Git (and Git Bash on Windows) and
   Claude Code, with a link to install what is missing and *Check again*.

Then start a new chat. Its row shows **Where it runs** (Cloud, or this
computer) and, for this computer, the **project folder**. A local chat has no
cloud repository or branch picker, and lists only this computer's models. A
local chat shows a laptop icon in the sidebar.

Each chat works in its own copy of your folder (a Git worktree beside it) and
commits there, on a `ytimesy/local-…` branch; your own checkout is not touched.
Keys stay in your system's keychain and never reach ytimesy.

**From another device.** Signed in to ytimesy.com in any browser, set **Where
it runs** to one of your computers that is online (the app must be running and
the computer awake) and pick one of its folders and models; the chat runs on
that computer and appears in every browser.

**Move to cloud.** Above a local chat's message box (in the app, on the
computer it runs on), *Move to cloud* pushes the chat's branch to the folder's
`origin` with your own Git credentials, then the next message runs in the
cloud. It needs a remote you can push to.

What does not work yet: [docs/desktop-known-limitations.md](../../docs/desktop-known-limitations.md).

## Everyday

- **Tray or menu bar icon**: shows whether local chats are running, opens the
  window, and has *Launch at Login* and *Quit*. On Windows and Linux, closing
  the window keeps ytimesy in the tray while local chats run here (turn that off
  in the tray menu).
- **Notifications** when a chat finishes or needs you; the Dock icon or
  taskbar button shows it too.
- **Attach files** by dropping them on the message box or pasting a screenshot.
- **Offline?** The app says so and reconnects by itself.
- **Updates** download in the background and install when you quit. ytimesy
  asks before quitting while a local chat runs. Help › Updates switches between
  Stable and Beta.
- **Shortcuts**: ⌘/Ctrl+N new window, ⌘/Ctrl+, settings, ⌘/Ctrl+Shift+L
  continue a local agent session, ⌘[ / ⌘] (Alt+←/→) back and forward.
- **Something wrong?** Help › Copy Diagnostics copies versions and states (no
  folder names, keys or chat text) to paste into a message to us, or Help ›
  Report an Issue.

## Privacy and security

The window shows only ytimesy; every other site (including GitHub pages that
are not sign-in) opens in your browser. Pages run sandboxed with no access to
your computer; the app's few local features are offered only to ytimesy's own
pages and checked on every call. Model keys and this computer's identity are
encrypted with the system keychain (macOS Keychain, Windows DPAPI, a Linux
keyring; without a Linux keyring the app says so).

- **Cloud chats** are collected as on the web: stored in your account, with
  the same analytics choice, and used to improve ytimesy only if you turned on
  "Help improve ytimesy".
- **Local chats** send model requests straight from this computer to the
  provider you chose, never through ytimesy, and your project files stay on
  this computer. The chat's messages and tool output are still saved in your
  account's history, so the chat shows in every browser, and the folder's path
  and name are stored with the chat and your computer. They are never
  analytics content, never training data, and nothing records the page while
  one is open.
- **Anonymous usage stats** (counts and crash reports: events and error
  reports carry no code, files, paths, prompts or keys; a native crash report
  is a memory snapshot and can contain chat text) follow the one choice you make in the app's privacy step.
- **No session replay in the app.** The desktop app never records sessions.
- **Help › Copy Diagnostics** copies versions and states only; you paste it
  yourself, nothing is sent.

Details: [docs/local-execution.md](../../docs/local-execution.md#privacy-and-telemetry).

---

## For developers

| Piece | File |
|---|---|
| Window, links, menu, tray, permissions, deep links, quit | `src/main.ts`, `src/navigation.ts`, `src/tray.ts` |
| Browser sign-in (loopback) | `src/browser-sign-in.ts`, server `src/server/auth/desktop-sign-in.ts` |
| `window.ytimesyDesktop` (only on the app's origin) | `src/preload.ts`, contract `src/domain/desktop-bridge.ts` |
| Local chats: keychain store, runner, requirements | `src/local/` |
| Continue a local agent session in the cloud | `src/local/handoff.ts`, `src/local/worker.ts` |
| Updates, channels, start-health rollback | `src/updates.ts`, `src/update-health.ts` |
| Preferences, login item, diagnostics | `src/preferences.ts`, `src/login-item.ts`, `src/diagnostics.ts` |
| `git`/`gh` from the user's shell PATH; Git for Windows | `src/shell-path.ts` |

```sh
pnpm install                       # at the repository root
cd packages/desktop && pnpm install
pnpm start                         # against https://ytimesy.com
pnpm start -- --app-url=http://localhost:3000   # against a local server
pnpm typecheck
pnpm vitest run packages/desktop   # from the root
```

`YTIMESY_APP_URL` works like `--app-url` (a packaged app accepts only ytimesy
hosts and this computer). End-to-end harnesses (no account needed):
`harness/local-serve.mts` (local chats), `harness/sign-in-serve.mts` (browser
sign-in), `harness/update-serve.mts` (auto-update), and `pnpm harness` (the
local-session hand-off). Building, signing, releasing and rolling back:
[docs/desktop-release.md](../../docs/desktop-release.md).

Telemetry details: every page event carries `client: desktop` with
`desktop_version` and `desktop_os`; the app's own events (`offline_shown`,
`page_crashed`, `update_ready`, local runner states) are handed to the page and
sent under the user's consent (`src/domain/analytics.ts` checks every
property). Launching and supporting a release:
[docs/desktop-launch-checklist.md](../../docs/desktop-launch-checklist.md).
