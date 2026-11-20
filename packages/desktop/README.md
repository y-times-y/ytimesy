# ytimesy desktop

The ytimesy app for macOS, Windows and Linux (Electron).

- **Cloud:** the window shows the ytimesy web app itself (ytimesy.com by
  default), so chats, Diff, Terminal, Desktop, Memory and settings look and work
  exactly as on the web, and deploys reach the app without an update.
- **Local:** the app reads the coding-agent sessions on your computer
  (Claude Code, Codex, Cursor, Gemini CLI, OpenCode, Pi, Grok). In *Continue
  your agent session* (onboarding, or Settings › Import, or **File › Continue
  a Local Session…**) pick one and press **Continue in the cloud**: your work,
  including uncommitted changes, is pushed to a new `ytimesy/…` branch with
  your own Git login, the session is uploaded, and a cloud chat continues it.
  Your working tree, index and branch are not touched. Untracked files and
  `.env` values go up only if you tick them.

The import is the `ytimesy` CLI's own (`packages/ytimesy-cli`,
`npx ytimesy continue`), run inside the app with the session you picked, so
both push, redact and upload the same way.

## How it fits together

| Piece | File |
|---|---|
| Window, links, menu, permissions, deep links | `src/main.ts`, `src/navigation.ts` |
| `window.ytimesyDesktop` (only on the app's origin) | `src/preload.ts`, contract in `src/domain/desktop-bridge.ts` |
| Local sessions and the hand-off (no Electron) | `src/local/handoff.ts` |
| Runs them off the main process | `src/local/worker.ts` |
| The page's side | `src/features/local-import/desktop-handoff.tsx` |
| `git`/`gh` from the user's shell PATH | `src/shell-path.ts` |

Security: context isolation, sandboxed renderer, no Node in pages. The bridge
exists only on the app's origin, and the main process checks every call's
sender. Sign-in (GitHub, Google) stays in the window so its cookies land in the
app. Every other site opens in your browser. File, `javascript:` and unknown
links are refused. Electron fuses disable `ELECTRON_RUN_AS_NODE`,
`NODE_OPTIONS` and the inspector in packaged builds.

## Develop

```sh
pnpm install                       # at the repository root (esbuild, sources)
cd packages/desktop && pnpm install
pnpm start                         # against https://ytimesy.com
pnpm start -- --app-url=http://localhost:3000   # against a local server
pnpm typecheck
pnpm vitest run packages/desktop   # from the root
```

`YTIMESY_APP_URL` works like `--app-url`. Plain http is accepted only for
localhost.

**See the local hand-off without an account:** `pnpm harness` makes a
throwaway home with a Git repository and a Claude Code session, serves the real
*Continue your agent session* card against the CLI's stand-in server (the
app's own request schemas and plan), and opens the app on it. Nothing leaves
the machine.

## Installers

```sh
pnpm dist          # this OS's installers in release/
pnpm dist:dir      # unpacked app only (quick check)
```

| OS | Output |
|---|---|
| macOS | `.dmg` and `.zip`, arm64 and x64 |
| Windows | NSIS `.exe`, x64 and arm64 |
| Linux | `.AppImage` (x64, arm64) and `.deb` (x64) |

The *Desktop* GitHub workflow (`.github/workflows/desktop.yml`) builds all
three on demand or on a `desktop-v*` tag. Builds are unsigned unless these
repository secrets exist: `DESKTOP_CSC_LINK` and `DESKTOP_CSC_KEY_PASSWORD`
(a macOS Developer ID or Windows code-signing certificate), and for macOS
notarization `DESKTOP_APPLE_ID`, `DESKTOP_APPLE_APP_SPECIFIC_PASSWORD`,
`DESKTOP_APPLE_TEAM_ID`. Unsigned macOS builds need right-click › Open the
first time; unsigned Windows builds show SmartScreen.

`ytimesy://open/?project=…&chat=…` links open that page in the app.

## Not yet

- Auto-update: the app's pages update with every deploy, but the shell itself
  doesn't update yet (needs a release feed: electron-updater with GitHub
  Releases or S3).
- Chats that *run* on this computer (the agent's tools working on a local
  folder) are not built: today every chat runs in the cloud, and local work
  reaches it through the hand-off above.
