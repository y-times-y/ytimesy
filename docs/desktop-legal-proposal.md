# Desktop app: proposed Privacy Policy and Terms text

**PROPOSED FOR OWNER/LAWYER REVIEW. NOT LIVE.** Nothing in this file has been
added to `src/content/legal/privacy.md` or `terms.md`. Written 2026-11-30 from
the code on branch `desktop-try` (66589306). Each paragraph is followed by the
code or doc it rests on, so the reviewer can check it. Bracketed notes are
questions for the owner, not text to publish.

Existing documents read: `src/content/legal/privacy.md` (last updated
2026-11-16) and `terms.md`. Section numbers below are theirs. If the text is
adopted, the "Last updated" date and the Terms/Privacy version that sign-in
records ("which version of the Terms and this policy you accepted") change, so
signed-in users are asked to accept again.

## Facts the text must not contradict

1. **Local chats are not kept off ytimesy's servers.** A chat that runs on the
   user's computer is in the same account history as a cloud chat: its
   messages, tool output and checkpoints go to ytimesy so any browser can show
   it (`docs/local-execution.md`: "Same account"; the device's turn uses the
   edge's checkpoint, progress and finalize endpoints). Do not write that local
   chats "never leave the computer". What never leaves it: the model traffic
   (it goes straight from the computer to the model provider), the model keys
   and logins, and the project files as files.
2. **Folder paths are stored.** `agent_session.device_folder` (up to 1,024
   characters) and `local_device.capabilities` (allowed folders as name and
   path, provider ids, a plan's model ids) are rows in the main database.
3. **Analytics carry no paths.** The app's events are names only; every
   analytics property is checked against an allow-list
   (`src/domain/local-chat-analytics.test.ts`). Page views are path-only and
   project pages collapse to `/projects`.
4. **The desktop app never records sessions** (`replayRecords`, `desktop`
   flag, `src/features/analytics/replay-choice.ts`). The web's masked replay
   is unchanged.
5. **Local chats are never training data**, and placing a chat on a computer
   withdraws the eligibility of its earlier turns (`docs/local-execution.md`,
   "Privacy and telemetry"; `trainingEligibleAtTurnStart`).
6. **Keys and logins stay in the OS keychain** (Electron `safeStorage`: macOS
   Keychain, Windows DPAPI, a Linux keyring). Without a Linux keyring they are
   saved obfuscated, not encrypted (`local-devices-settings.tsx`).
7. **Update checks reach GitHub**: the app reads `latest*.yml` and downloads
   installers from `github.com/y-times-y/ytimesy/releases` every four hours
   and at start (`packages/desktop/src/updates.ts`). GitHub sees the
   computer's IP address and the request.

## Privacy Policy

### Add to "The short version" (after the memory bullet)

> - **The desktop app.** ytimesy also has an app for macOS, Windows and Linux.
>   It shows ytimesy.com in its own window, so everything above applies to it.
>   It can also run a chat **on your own computer**, in a folder you choose,
>   with your own model keys or logins. Those keys and logins are stored on
>   your computer, in its system keychain, and never sent to us. A local chat's
>   messages are still saved in your ytimesy account, like any chat, so you can
>   see it in a browser; its model requests go straight from your computer to
>   the model provider you chose. Local chats are never used for training. The
>   app does not record sessions.

### Add to section 1, "What we collect" (new paragraphs after "Workspaces")

> **Desktop app and your computers.** When you sign in to the
> desktop app, it registers the computer with your account and we create a record of that computer: the name you give it, its
> operating system and app version, when it was last online, how many local
> chats it is running, and what it offers: the model providers you have set up
> (not the keys), the model names of a ChatGPT plan you signed in with, and the
> project folders you allowed, with their names and paths. For each local chat
> we store the folder it works in and the computer it runs on. Other devices (the web app,
> your phone) can start chats on a computer only if you turn on "Let my other
> devices start chats here" in the app on that computer; it is off by default.
> You can turn the computer off or remove it in Settings, which stops it from
> running chats.
>
> **Local chats.** A chat that runs on your computer is stored in your account
> like any other chat: your messages, the agent's replies and tool output
> (commands run, their output, file contents the agent read or wrote, diffs),
> and checkpoints of the turn. Your project files stay on your computer, in a
> separate Git worktree and branch (`ytimesy/local-…`) beside your folder; we
> receive only what appears in the chat. If you choose "Move to cloud", the app
> pushes that branch to your repository's `origin` using your own Git
> credentials, and the chat then continues in a cloud workspace as described
> above. Your Git credentials are not sent to us.
>
> **Model keys and logins on your computer.** API keys, a ChatGPT (Codex)
> login and similar are encrypted with your system keychain (macOS Keychain,
> Windows DPAPI, or a Linux keyring; on a Linux computer without a keyring the
> app says they are saved obfuscated, not encrypted). They are not sent to us.
> A local chat's requests go from your computer straight to the provider, under
> your own agreement with it. If you choose "Use it" for a login already on your
> computer (for example the Codex command-line tool's), the app copies it into
> its own keychain entry; it does not read it otherwise. Claude Code, when you
> use it, runs as your own installed `claude` program under its own login.

### Add to section 1, after "Analytics and masked session replay" (the section that describes replay)

> **In the desktop app.** The app never records sessions. Right after you sign
> in it asks, on one card and with every switch off, whether to "Share usage
> and crash reports". That covers counts and crash reports; nothing is collected
> until you say yes. Events and error reports carry no code,
> files, folder names, prompts or keys. A native crash report is a memory
> snapshot of the app and can contain chat text; it is kept 30 days.
> The app has no separate cookie banner. The app's own events (that it opened,
> was offline, a window crashed, an update was ready, the local runner started
> or refused) are sent only if you say yes, together with the app version and
> operating system. While a local chat is open, page recording and page error
> text are off. Server error reports redact paths under a home folder. The
> app's "Help › Copy Diagnostics" copies app and system versions, update
> state and the on/off state of local chats to your clipboard; nothing is
> sent unless you paste it to us.

[Owner: the existing text says replay is on by default outside the listed
regions. In the desktop app the switch is off in every region until you turn
it on (the app treats itself as an opt-in region), so the app's analytics
default is stricter than the web's. Confirm that wording before publishing.]

### Add to section 4, "Training data" (desktop)

> **In the desktop app,** the same card asks "Let ytimesy learn from my cloud
> chats" (off unless you turn it on), under "If you use cloud agents": those
> chats run on ytimesy's servers and are saved in your account. The choice
> applies to cloud chats only; chats on your computer are never used. If you
> have not answered before your first cloud send, the app asks then, before
> anything is sent. You can change it any time in Settings > Privacy.

### Web decisions (legal-sensitive, NOT done in this change)

1. The web keeps its first-screen "Help improve ytimesy" card (on by default outside the EU/UK) and its cookie banner. Because cloud is the web's default, the owner decides whether the web card should also start off, and whether its wording should name "cloud chats".
2. Whether the web's session replay and analytics default (on with a notice outside opt-in regions) stays, now that the desktop is opt-in everywhere.
3. Whether the web should refuse a cloud turn for an account with no recorded answer (today only the desktop is refused; a web account that never answered is treated as off for training, as before).
4. Whether the answer recorded with source `cloud-first-use` needs its own line in the audit wording.

### Add to section 4, "Training data" (a bullet under "What is never used")

> - chats that run on your computer, any chat that has ever run a turn there
>   (even if it later moved to the cloud), and the cloud helper chats of such
>   a chat. Placing a chat on a computer withdraws the eligibility of its
>   earlier turns.

### Add to section 5, "Model providers and subscriptions"

> **Models on your own computer.** In the desktop app you can run a chat with a
> key or login stored on your computer. Then ytimesy's servers do not make the
> model request: your computer sends your prompt, the conversation, and the
> files and tool output the agent needs directly to the provider you chose,
> under your agreement with it. Your use of a subscription this way (a ChatGPT
> plan, a Claude plan through the Claude Code program, an xAI account) is
> governed by that provider's terms, as for any subscription connected to
> ytimesy.

### Add to section 7, "Who else receives data (subprocessors)" (table row)

> | GitHub, Inc. (releases) | Hosts the desktop app's installers and update files; receives the update request | The computer's IP address and the app version in the request | United States |

[Owner: GitHub is already listed for sign-in and repositories; either extend
that row or add this one.]

### Add to section 9, "How long we keep it" and 10, "Deleting your data"

> A local chat is kept and deleted like any other chat. Deleting your account
> removes your computers and the folder names and paths we stored with them.
> Files that the app or the agent wrote on your computer, the worktrees and
> `ytimesy/local-…` branches, are yours and are not deleted by us.

[Owner: confirm account deletion cascades to `local_device` rows. The
migration declares `local_device.user_id ... on delete cascade`
(`20261121200000_local_devices.sql`), and `agent_session.device_id` is
`on delete set null` with the folder kept on the session, which is removed with
the session. Verify against the deletion code before publishing.]

### Add to section 12, "Security"

> The desktop app shows only ytimesy pages in its window; other sites open in
> your browser. Its pages run in a sandbox without access to your computer, and
> the few local features the app offers (running a local chat, keys, folders)
> are available only to ytimesy's own pages and are checked on every call.
> Sign-in with GitHub or Google happens in your own browser, which hands the
> app a one-time code for your account over a local address (`127.0.0.1`);
> the code works only together with a secret that only the app holds and
> expires within two minutes.

## Terms of Service

### Add to section 1, "The service, and the beta" (new paragraph)

> **The desktop app.** ytimesy offers an app for macOS, Windows and Linux. It
> is part of the service. It is provided as-is and may be unsigned or in beta:
> your system may warn you when you install it. It updates itself in the
> background and installs updates when you quit it; you can choose the Stable
> or Beta channel in Help › Updates. Installing the app does not change the
> rest of these terms.

### Add to section 5, "Models, subscriptions and third-party services" (new bullets)

> - **Local chats.** In the desktop app a chat can run on your own computer,
>   in a folder you choose, using a key or login stored on your computer. You
>   are responsible for that computer, its files and its network. The agent
>   can read and change files in that folder's separate worktree and run
>   commands on your computer with your permissions: only add folders you are
>   willing to let an agent work in, and review its changes before you merge
>   or push them (see section 8). We are not responsible for loss or damage on
>   your computer.
> - **Your logins.** You may only connect a key or login that you are entitled
>   to use this way. Reusing a login from another program (for example the
>   Codex command-line tool) copies it into the app's keychain entry; if the
>   provider signs one of them out as a result, that is between you and the
>   provider.

### Add to section 8, "Agents act for you; review their work"

> A chat on your computer works in its own Git worktree on a `ytimesy/local-…`
> branch and commits there; it pushes only when you approve (or when you choose
> "Move to cloud"). Review the branch before merging it into your own work.

[Owner: this is how the code behaves (agent pushes to the main branch are
refused and offered as a card to approve; `docs/local-execution.md`,
desktop-preview checks). Confirm with the pushing rules in
`src/server/jobs/device-workspace.ts` before publishing.]

### Add to section 13, "Disclaimers"

> The desktop app and local chats depend on your computer, operating system,
> Git, and any model programs you use. They may not work on every system, and
> Windows and Linux support is new. Updates may need you to quit the app.

## Open questions for the owner or lawyer

1. Whether a first-run notice in the app (not only the Policy) must list the folder-path storage; the settings page does not say it today.
2. Whether the Terms should name the Claude Code, Codex and xAI programs, or only say "a subscription or login you connect".
3. Whether sending the update request to GitHub needs its own line for users in the EU/UK (it is the IP address); a self-hosted update feed would remove it.
4. The Policy's "Cookie settings" language does not apply in the app; confirm the one-time privacy card (opt-in, every switch off) satisfies each region's consent rule (`consent-tier.ts`), in particular the regions where analytics waits for an Accept.
5. Whether a local chat's transcript should be offered as "delete and keep local only" (not built).
