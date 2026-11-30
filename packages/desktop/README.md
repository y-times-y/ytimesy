# ytimesy for macOS, Windows and Linux

The ytimesy app on your computer. It is ytimesy.com in its own window, so
chats, Diff, Terminal, Desktop, Memory and settings look and work exactly as on
the web and improve with every update of the site. On top of that it can run
chats **on your own computer**, in your own folders, with your own model keys,
your ChatGPT plan or Claude Code.

## Install

Download the installer for your system from the
[latest desktop release](https://github.com/y-times-y/ytimesy/releases?q=desktop-v):

- **Mac** (Apple silicon or Intel): `ytimesy-…-mac-universal.dmg`. Open it and
  drag ytimesy to Applications.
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

Open **Settings › This computer** (File › This Computer…):

1. **Run chats here** connects this computer to your account.
2. **What this computer needs** checks for Git (and Git Bash on Windows) and
   Claude Code, with a link to install what is missing and *Check again*.
3. Add a model key, sign in with your ChatGPT plan, or use Claude Code.
4. **Add folder…** picks the project folders chats may work in.

Then, in a new chat, set **Where it runs** to this computer and pick a model.
From ytimesy.com in any browser you can do the same on another of your online
computers. Each chat works in
its own copy of your folder (a Git worktree) and commits there, on a
`ytimesy/local-…` branch; your own checkout is not touched. Keys stay in your
system's keychain and never reach ytimesy.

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
keyring; without a Linux keyring the app says so). Analytics follow the same
consent as the website; no path, file name, prompt, key or chat content is
ever sent.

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
property).
