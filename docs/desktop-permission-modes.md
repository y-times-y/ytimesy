# Permission modes for chats on the user's computer

Status: in progress, 2026-12-25. Today every local chat runs with full access:
its commands run as the user, with no fence (`local-workspace-machines.ts`),
and Claude Code runs with `bypassPermissions` (`device-claude-code.ts`).

| Mode | Edits in the project | Commands | Outside the project |
|---|---|---|---|
| Ask first | asks | asks | asks |
| Accept edits | runs | asks | asks |
| Auto (default for new chats) | runs | runs inside a fence | asks |
| Full access (existing chats keep it) | runs | runs | runs |

Auto ships first. Cloud chats are unchanged: the machine is the fence.

## The fence on macOS (measured 2026-12-25, macOS 25.5, `sandbox-exec`)

About 10 ms per command.

| Works inside | Blocked |
|---|---|
| edits in the worktree, `git commit` | writes elsewhere in the home folder, `~/.zshrc` |
| `npm install`, Node, Python, `cc` | reading `~/.ssh`, `~/.aws`, `~/.gnupg`, keychain files |
| a local server and calls to it | the repository's git hooks and config |
| HTTPS, `git ls-remote` with the saved login | `open`, `launchctl submit`, crontab, Docker |
| a private tmux server (what it starts stays fenced) | another tmux server, a nested `sandbox-exec` |

Findings the code must respect:

- **tmux.** Long commands run in sessions of ytimesy's tmux server and take
  the fence of whoever STARTED that server, so a fenced chat needs a server
  of its own (`TMUX_TMPDIR`), never the shared one.
- **AppleScript.** Without `(deny appleevent-send)` a fenced command can make
  another app act for it. With the Apple event service denied, `osascript`
  hangs instead of failing: it needs a quick, plain refusal.
- **`gh`** cannot read its login inside (the token is in the keychain).
- `/tmp` is writable inside, so a project kept there is not protected from
  its own chats.

## Asking

Reuse the shape of the push approval (`push-approval.ts`): the refusal tells
the agent what to call, a card shows the exact command, and the user's answer
runs that command once. No second approval system.

## Other routes

- Claude Code: `--permission-mode auto`, prompts answered by the same card.
- Linux: `bwrap`, when installed. Windows: no simple fence. Where there is
  none, the mode is shown as unavailable, never as if it protected.
