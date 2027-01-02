# Changelog

What changed in the ytimesy desktop app, newest first. The window is the live
web app, so most web changes reach everyone with a deploy and are not listed
here; this file is for the app itself (its shell, local chats and updates).
Versions and channels: [docs/desktop-versioning.md](../../docs/desktop-versioning.md).
To release: rename `Unreleased` to the version and date, then tag
`desktop-v<version>`; the draft release uses that section as its notes.

## [0.2.1] - 2027-01-01

### New
- Sign in with Grok for chats on this computer, from the model list or Settings > This computer. Approve a code at xAI, no command line needed. The sign-in is renewed while the app is open, so it does not run out between uses.

### Changed
- The model list says when Grok is signed out on this computer, and "Using your Grok plan" when it is signed in.

## [0.2.0] - 2026-12-31

The first stable version. From here on, versions are plain numbers.

### New
- Settings > This computer has an Early access switch: get new versions first.
- A notification when a thread finishes, fails or needs you. Clicking it opens the thread.
- Claude Code updates itself when it is too old for a model in the list. It waits until nothing is using it.

### Changed
- The app starts faster.
- The first word of a Claude Code answer comes sooner.
- "Beta" shows in the version only with early access on. New installs start without it.
- Your other devices, signed in to the same account, can read, message and stop the chats on this computer without asking each time. To turn that off, or to be asked once for each new device, open Settings > This computer. Starting new chats from another device is still off until you turn it on.
- Typing stays quick while agents write.

### New
- Dictate a message with the microphone in the message box. The sound stays on your computer; macOS asks once.

### Fixed
- A stopped message no longer says it "lost its place" after a reload.
- Importing sessions never leaves a chat without its history.
- Cancel on a "Waiting for" line takes the line away at once.

## [0.2.0-beta.15] - 2026-12-29

### New
- Claude Code stays ready between messages in a chat on this computer, so your next message starts right away. It stops when idle, or when your Mac is low on memory.
- A chat says what it waits for, such as "Connecting to PostHog", and when the connection dropped, instead of only "Thinking".
- When a subscription runs out, a chat on this computer can carry on with your Grok subscription too.

### Changed
- A tool server that does not answer holds up Claude Code for about ten seconds at most, and only the first message.

### Fixed
- After Stop, the next message to a chat or a subagent starts new work instead of failing.
- Messages are kept when the app crashes, when a chat moves to the cloud, and when a send is refused late.
- The context card shows the right split for Claude Code chats.
- When a chat carries on with your other subscription, the Usage tab counts each model's tokens under that model.
- A first message on a Mac with no working model says what to do next.

## [0.2.0-beta.14] - 2026-12-27

### New
- When your Claude or ChatGPT subscription runs out in the middle of a chat on this computer, the chat carries on with the other one, subagents too. It never moves to a paid API key by itself.
- When your Mac is low on memory, a new chat shows what uses it and asks whether to start in the cloud or here.
- Click the context ring to see what fills the context and where it compacts, and to compact now.
- Side chats work beside chats on this computer.
- Videos and big files go into a chat on this computer as their path, with no size limit.

### Changed
- Claude Code chats say what they are doing, such as "Thinking, 20s" or "Writing a command, 180 lines".
- Diffs with very long lines show their edits. Videos and pictures show what they are, with a button to open them.

### Fixed
- When something outside the app interrupts Claude Code, the chat goes on by itself once. If it happens again, it says so and offers Continue.
- One failed look at a project folder no longer stops your message or sends you to System Settings. ytimesy looks again another way, and names a permission only when the system really refuses.
- A background command that finished no longer shows as Interrupted.

## [0.2.0-beta.13] - 2026-12-26

### New
- An agent can wake itself: at a time, when a command ends, on a GitHub event, or when something calls a private address.
- An agent can change its own model and reasoning. It asks you first when the new model is billed to a paid key.
- Threads in a project read and message each other when it helps, Claude Code ones too, without you asking. If they get stuck in a loop, they stop.

### Changed
- Help › Updates calls the newest versions Early access instead of Beta.
- Claude Code chats on your computer work on files the way cloud chats do: with Bash, and an image viewer for pictures. If you have your own Claude Code hooks or rules for its file tools, those tools stay on.

### Fixed
- When a background command ends, the chat shows a card that says Finished or Failed, with the reason. It looked like a message you had typed.
- Click an image an agent names, a screenshot in a temporary folder too, and it opens. It said "No image preview for files here."
- With Claude Code, the context ring keeps its number while a turn runs. It said "No usage reported yet" until the turn ended.
- Background commands: the list shows only what still runs, and commands nobody needs are no longer left running.
- Opened straight from the download window or from Downloads, ytimesy could never update itself. It now offers to move to Applications, and opens the copy you already have there if that one is as new.
- The first message in a project with no commits yet gets its answer.
- A busy computer is no longer mistaken for a missing permission: ytimesy waits longer for a project folder instead of sending you to System Settings.

## [0.2.0-beta.12] - 2026-12-25

### Changed
- With Claude Code on this computer, an answer shows as it is written instead of all at once at the end. Stopping it, or sending it a message, keeps what it had written.
- ytimesy's own agent works on your files with just bash. Its separate read, write and edit tools are gone. Claude Code on this computer keeps its own tools.
- An agent picks the model and reasoning level for each helper it starts, and so can its helpers.
- Animations and scenes pause while nobody can see the window, and a working chat costs your Mac about a third of what it did.

### Fixed
- A message you send now, or the Super agent's steer, reaches a thread working on your computer at once: while it writes, it stops and reads it; while it runs a command, it reads it right after. It no longer waits for the turn to end, and what it had already written stays in the chat. The Super agent now says what really happened: steered, queued or started.
- The Super agent can stop a thread working on your computer, and interrupt it with a new message.
- Project secrets stay hidden in long output, in the output of a command that is still running, and in what an agent is told when a background command ends.
- On a busy Mac the app could open and stay on its loading page. It opens now.
- The app froze now and then in its first second, inside macOS's menu bar icon code. The icon now appears about 3 seconds after the start, which makes that much rarer.
- A message sent again after a lost answer runs once on your computer, not twice.

## [0.2.0-beta.11] - 2026-12-23

### Changed
- Updates restart faster, in about half the time on Apple silicon. Apple silicon and Intel Macs each get their own app, about half the size. "Restart to update" appears only when the update is ready, and the window says Updating… until the app closes.
- When you agree to move a chat to the cloud, only your newest message counts. A "yes" you send while the agent is still working is now taken, and a Super agent's "yes" is not.
- The plan, the question and the result of a move to the cloud all count the same thing: messages.
- A chat in the cloud that cannot go back to your computer yet says so.
- Ask "group my sidebar by project, Super agent on top" and the agent does it: a mod can now tell which project each row belongs to.
- "Turn yourself into a manga" changes the app: agents know that "yourself" means ytimesy. A request about your own project or page stays that.
- Ask your Super agent on this computer to change the app and it starts a thread that does it. An agent in the cloud says where to ask instead.

### Fixed
- A chat on your computer keeps the model you picked when its repository is also a project in the cloud. It could lose the model after the first reply and take no more messages.
- A cloud chat stopped just as its message was starting no longer says Working for good.
- After a chat moves to the cloud, it keeps your "yes" and the closing message, even if you quit the app right after the move. A browser showing the chat switches to Cloud by itself.
- A command still running on your computer no longer shows as running forever in the moved chat.
- A working chat no longer shows as done for a moment right after you open it.
- The built-in browser no longer covers Settings or another chat.
- After a chat moved into another project, new chats in that project no longer fail to start.
- A model you pick in a chat that moved to the cloud stays picked when you look at another chat before sending.
- A ChatGPT plan's model you pick in one chat is the one your next new chat opens on. The new chat could ask for a model instead.
- When a new chat cannot be made, the app says why and offers "Try again". It could stay silent.
- A message sent before a folder is chosen stays in the box once, with its files. It came back twice.
- When a new chat cannot be made on the first try, the letters you type next stay in the box, and no other chat opens over it.
- In a browser, typing on right after the first message of a new chat on your computer no longer loses letters. A second message goes to the same chat.
- When the push for a move to the cloud makes no progress for two minutes, for example because git waits for a sign-in, the move stops and says so. The chat stays on your computer.

## [0.2.0-beta.10] - 2026-12-22

### Added
- A message waiting in a chat on this computer can be sent now, edited or removed.
- A project's first Super agent on this computer can be archived.

### Changed
- Stop ends only the running reply. Messages you already queued stay and run in order.
- The question before a browser can show this computer's chats says more clearly what it allows.

### Fixed
- Claude Code chats on this computer can move to the cloud. The Cloud side of the toggle did nothing for them before.
- Only a message you sent yourself approves a move to the cloud or setting up git in a large folder. A Super agent's message no longer counts as yours.
- A dev server or another command left running no longer blocks the next message.
- A reply is no longer lost after a command is stopped.
- Stop works on a chat that was already running when the page was reloaded.
- A browser no longer loses track of this computer's logins, which left a message unsent in the box.
- Opening a project's Super agent right after adding a folder no longer jumps to a new chat.

## [0.2.0-beta.9] - 2026-12-21

### Added
- Claude Opus 5.6 and Sonnet 5.6, at the top of the model list.
- Plugins an agent writes for you show an approval card: Approve, Always approve plugins, or Decline. Nothing runs until you allow it.
- A plugin can feed live data to a panel, so a chat can build you a panel that stays up to date.
- Claude Code chats can change ytimesy as well as our own agent does: they see the result, get the same check, and fix what is wrong before they finish.
- Dithered artwork for backgrounds and panels.
- After a reply in a chat on this computer, the empty box suggests your next message in grey. Tab takes it into the box (it is never sent for you); typing dismisses it. On by default; Settings, Chat, "Suggest next message" turns it off, and then no request is made. Claude Code chats use its own suggestion on Claude Code 2.1.321 or newer.
- Pages and charts an agent makes show inside the reply, in your theme.
- The Usage tab has one history for cloud and computer chats.
- A chat's row in the sidebar shows its model's logo and where it runs.

### Changed
- While an agent changes the app, your window stays still: it checks its work in a hidden window, and a changed panel or background swaps without a blink.
- Agents have more freedom in how they design a change.
- The card after a change shows the part that changed, and names a plugin when nothing visible changed.
- Settings, Mods has simpler rows, and "Suggest next message" is under Settings, Chat.
- Updates are checked shortly after the app opens, every hour, and when your computer wakes.

### Fixed
- A message sent while an agent works stays visible until its turn starts.
- Typing right after you start a chat no longer loses letters or the cursor.
- A message sent after Stop is no longer dropped.
- Art in the sidebar and other regions shows.
- A chat that has ended no longer shows as working, and one still running no longer shows as done.
- Every finished turn counts in Usage, on Claude and ChatGPT plans too.
- With a mod on, "Follow up…" no longer shows through under the suggested message.
- A chart or another mod view that loaded while the app was slow to start no longer says it could not be drawn.
- Pressing Enter right after sending a message no longer does nothing: the second message waits behind the first.
- Stop stays there while a message you just sent is on its way.
- The folder and model you pick for a new chat stay picked: on a slow connection the chat could go back to the project's folder and work there.
- A message that could not be sent goes back to its own chat's message box, even if you typed something else or opened another chat meanwhile.
- Stop no longer comes back for a moment after a reply has finished.
- A new chat's first message no longer stays on "Sending…" in an empty cloud chat while it runs in another chat on this computer.
- On a Mac, the app no longer closes by itself when a chat that changes the app ends while a picture is being taken.

## [0.2.0-beta.8] - 2026-12-20

### Fixed
- A Claude Code chat on this computer no longer takes every local chat down with it: the message stayed unanswered, chats stuck on "working" and Stop did nothing until the app was reopened.
- If the local runner stops for any reason, it now starts again by itself, and chats it left running are marked interrupted, and their Super agent is told.

## [0.2.0-beta.7] - 2026-12-15

### Added
- Computer use has a "Turn on computer use" card in the chat when the agent needs your desktop and it is off, and an "Always allow this app" choice in the approval dialog. Allowed apps are listed under Settings, Computer use, each with Remove. Terminals and other sensitive apps still ask every time.
- A push to your main branch from a chat on this computer shows an approval card: Approve, Deny, or Approve and always allow for this project.
- Hovering a chat on this computer shows its model's icon, as it does for cloud chats.
- Customizations, for accounts that have them turned on:
  - Ask any chat to change ytimesy itself. The change is checked in the real app before you see it, with before and after pictures, Keep and Undo.
  - Themes: two base colours set the whole palette, a built-in light look, code and terminal colours, your own fonts, and a contrast check.
  - Mods can redraw built-in parts (the thread list, the new thread screen, file viewers, diffs and code blocks), draw behind the app, and follow your theme.
  - Live blocks in replies (charts and checklists you can tick), full mod pages in the sidebar, command palette entries, thread badges and menus, actions on selected text, overlays and a composer menu.
  - Option-Shift-Command-S turns on safe mode, which turns every customization off at once.

### Fixed
- Any chat that changes ytimesy can look at the window and gets the check, with before and after pictures. A chat does not have to be opened in the customizations folder.
- Helpers no longer crash when a chat starts one, and a run no longer ends with "The run could not save its latest progress".
- A helper's report shows as its finish card, never as a message from you, and a helper's worktree installs its own packages.
- The Super agent on this computer lists the models this computer runs, starts and retries threads on them, and tells you when a thread's turn ends.
- The browser opens only when a task needs a web page, and never takes over the side panel you have open.
- Links open in your default browser. If one cannot be opened you see a message with Copy and Open. In the terminal, a plain click on a link opens it, npm's "Press ENTER to open in the browser" works, and the terminal keeps its last line in view.
- A chat on this computer is no longer told it cannot use `gh`: your own GitHub login works there, as in any terminal.
- A closing browser page no longer ends in an "Object has been destroyed" error dialog.
- The terminal's last line no longer slips under the bottom edge of the panel, and wide output is no longer cut off on the right.

## [0.2.0-beta.6] - 2026-12-12

### Fixed
- GPT-6.3 Astra shows in your ChatGPT plan's models on this computer.
- Screenshots attached to a chat on this computer reach the agent without a refused request behind the scenes.

## [0.2.0-beta.5] - 2026-12-11

### Added
- Continue a session: when you continued an imported chat here and also kept working in the original tool, its row says the original is newer and offers "Import as new chat". That makes a second chat with the original's current history and leaves your first chat as it was.

### Fixed
- Each chat keeps its own model when you switch threads, reload or restart, including chats started from the sidebar, and a message always goes out on its chat's model.
- A chat that is working stays under Working while you open another chat.
- A folder added from a new chat gets its Super agent, and the Super agent sees every thread in it, including the ones still working. Chats that were filed under a cloud project move to their folder's project.
- The web app can read the chats on this computer again ("Not available yet" while the app was open).
- "Check for updates" opens the download page when an update cannot be installed in place.

## [0.2.0-beta.4] - 2026-12-10

### Fixed
- After a turn failed in a chat on this computer, every later message stayed on "Working on it" and was never sent. The chat now takes the next message, and one that was left waiting is sent.
- A chat on this computer opens on the model it was last sent on, instead of switching to another model after a reply or when you come back to the thread.

### Changed
- Continuing a session gives its project a Super agent, like any other project.

## [0.2.0-beta.3] - 2026-12-10

### Fixed
- A message waiting in a chat on this computer: Remove takes it out for good, and Remove or Send no longer leaves an imported chat empty.
- Settings and the model picker list a ChatGPT login as connected only when the app can use it. A login it could not read used to show Connected and then fail with "not signed in" at send; it is now picked up again from the Codex login on this Mac.
- Switching an imported chat from a ChatGPT model to Claude Code no longer fails with "Session is not available" and then blocks every later message. Claude Code cannot continue a chat that started on another model here yet, and the app says so at once.
- The model you chose is never swapped for another one by itself. If it stops being available, the composer asks you to pick another.

### Added
- If a chat cannot be drawn, a short card offers "Reload chat" instead of an empty page.
- Problems on the page, lost logins and stalled sends are reported (type and app version only, never chat content), following Settings > Privacy.

## [0.2.0-beta.2] - 2026-12-10

### Added
- A system notification when an update has downloaded and the app is behind other windows: "ytimesy 0.2.0 is ready", click to come back and restart. With the app in front, the in-app prompt is shown as before.

### Fixed
- Help > Check for Updates no longer turns into "Update Failed. Try Again" when a channel has no update feed yet: the menu keeps saying Check for Updates and the app reports it is up to date.

### Changed
- Usage and crash reports are on by default, with no privacy card at sign-in. Turn them off in Settings > Privacy. In the EU, EEA, UK, Switzerland, Turkey, South Korea and Quebec they stay off until you turn them on. The cloud question is asked before a first cloud send.

## [0.2.0-beta.1] - 2026-12-09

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
- A ChatGPT (Codex) or Grok login that is already signed in on your Mac is used right away: it is in the model picker with no setup step. Signing out of it keeps it out.
- A new chat on this computer starts on This computer with a ready model; choosing Cloud sticks for that chat.
- When no model works yet, a short setup card on this computer lists what to do: install or sign in to Claude Code, sign in with ChatGPT, or add an API key. Claude Code signed out shows "Claude Code: sign in" and a Check again button, not a raw error.
- The folder pickers have a New Folder button, so a folder can be picked or made in the Finder window.
- Continue a session: choosing a session imports it at once and opens it as an ordinary chat, scrolled to the latest message with the composer ready. Choosing it again opens the same chat. Its folder is allowed at once (no Finder step), and a folder that no longer exists is made when you send.
- A chat in a big folder, or in Downloads, Desktop or Documents, works in place with no git, and says so once. A real project folder gets git by itself, with no phrase to type.
- A project picker with search, one list (folders and repositories each marked) and "+ New project", which opens the ways to add a project inside the composer.
- Referral rewards are used with a "Use reset now" button when you reach a usage limit, not applied silently. Referral and the cloud usage windows show only for accounts that use the cloud.
- Helpers of a chat on this computer have a small Stop icon on hover.
- The installer window shows the 1/0 rain with an arrow from the app to Applications.
- Rename a chat on this computer from the sidebar.

### Changed
- Sign-in, the offline page and the first paint of the app were reworked so nothing jumps while the page loads.
- Switching between threads paints the chosen thread once, in place.
- A chat on a computer shows "This computer" on its hover card.
- New local chat stores are plain text, like other coding agents' session files: no recovery key and no key prompt. A store made before stays encrypted.
- After the last answer, "Saving changes" is quiet and appears only if the commit takes more than a second. You can send a follow-up while it saves, and the chat reads as done.
- This computer is called "This computer" from the first paint, instead of switching to the Mac's name.
- The sidebar says "No projects yet." when empty. Settings > Privacy no longer lists display diagnostics.

### Fixed
- Stopping a run no longer brings the stopped command back with your next message.
- A message waiting behind a run you stopped is dropped with a clear line instead of starting by itself later.
- The first message of a new chat stays in that chat.
- Using the built-in browser no longer switches the panel to the cloud desktop.
- Files named like secrets (`.env`, keys) are never committed by a chat's turn.
- Picking another project in the folder chip no longer snaps back to the first one.
- A new chat sent right after the app opens no longer stays on the old thread while its answer is stored elsewhere.
- The model picker shows a model's Speed while you browse it, even when another model is the chosen one.
- The rain animation is white and gray only.
- Settings > Import > Browse opens above Settings.
- When several helpers of a chat finish, every report reaches the lead chat.
- An unreachable model address now fails in a couple of seconds with a plain message.
