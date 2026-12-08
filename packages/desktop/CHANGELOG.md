# Changelog

What changed in the ytimesy desktop app, newest first. The window is the live
web app, so most web changes reach everyone with a deploy and are not listed
here; this file is for the app itself (its shell, local chats and updates).
Versions and channels: [docs/desktop-versioning.md](../../docs/desktop-versioning.md).
To release: rename `Unreleased` to the version and date, then tag
`desktop-v<version>`; the draft release uses that section as its notes.

## [Unreleased]

### Added
- Chats that run on your computer, with your own Claude Code, ChatGPT or key logins. Each chat works in its own git worktree and commits on its own branch.
- Continue your earlier Claude Code, Codex and Gemini sessions as ordinary chats. They import fast, stay in sync by themselves, and you can search and archive them like any chat.
- A built-in browser tab for the agent: it opens your local app or a docs page, looks, clicks, types and takes screenshots while you watch. Stop takes the page back.
- Fast mode for GPT models on this computer, from the model picker's Speed row.
- A Super agent (Y2) for each project on this computer, which follows that project's threads.
- Memory kept in plain files on this computer.
- Visuals in local chats: charts and diagrams drawn in the chat.
- Move to cloud: ask the agent to move a chat to the cloud. It shows its plan, you approve it, and only then is anything uploaded. Secrets move by name, never by value.
- Chat search in the sidebar, and a Threads menu to group and sort by status or project.
- Local-only mode (off by default for now): chats and projects on this computer have no record on our servers. The web app reads them live, only while the computer is online.
- Updates: Stable and Beta channels in Help > Updates, a downloaded update installs when you quit and never cuts off a running chat, and the app says clearly when an update is required.
- Version, channel and build in Settings and in the app menu's About panel, copyable.

### Changed
- Sign-in, the offline page and the first paint of the app were reworked so nothing jumps while the page loads.
- Switching between threads paints the chosen thread once, in place.
- A chat on a computer shows "This computer" on its hover card.

### Fixed
- Stopping a run no longer brings the stopped command back with your next message.
- A message waiting behind a run you stopped is dropped with a clear line instead of starting by itself later.
- The first message of a new chat stays in that chat.
- Using the built-in browser no longer switches the panel to the cloud desktop.
- Files named like secrets (`.env`, keys) are never committed by a chat's turn.
