# Local-first chats

Status: design, 2026-12-02. Base: branch `desktop-try` (`aed4b461`). No code, no
migration, nothing pushed. Read together with
[local-execution.md](../local-execution.md) and the Y² section of
[desktop-known-limitations.md](../desktop-known-limitations.md).

Marks used below: **[V]** verified by reading the code named next to it;
**[I]** inferred or proposed, not run; **[?]** unknown, needs a spike or a
query the owner must run.

## Owner decisions since the first draft (2026-12-02, from the user)

- **Update 2026-12-09 (owner decision): a new store is plain.** Chats are kept as readable text in the local database, like Claude Code's and Codex's session files: no key, no keychain use, no recovery key, no first-run dialog (`openStoreKey`, `PLAIN_KEY`, the `plain-store.txt` marker). A store created before this keeps its `keys.json` and stays encrypted; `openStoreKey({ encrypt: true })` still makes an encrypted one. Disk encryption (FileVault) is the protection for a copied file. The paragraph below is the earlier decision.
- **Encryption is in v1 and on by default.** It is not deferred (the draft recommended deferring field encryption to v1.1). Phase 1 grows accordingly; the key comes from the OS keychain, read once per launch and held in memory, so there is no repeated Keychain prompt (the user objected to those earlier). Settled by the spike ([local-first-spike.md](local-first-spike.md), section 2): field-level AES-256-GCM on `node:sqlite` with a recovery key; local search is an in-memory index (SQLCipher is the swap if full-text search over all chats becomes a requirement).
- **A computer that is off: the web and phone do not show its chats at all.** No neutral-label rows for an offline computer; they appear when the computer is on. Consequence to confirm: the 7-day transit queue is mostly unnecessary (a send needs an online computer), so its TTL can be minutes.
- **Usage telemetry stays** (counts, durations, outcomes, no content). Two things are named differently and must stay apart: analytics telemetry (under the person's analytics choice) and usage accounting for the allowances. DECIDED: local turns do NOT count against the 5-hour or weekly allowances (they use none of our resources) but DO count as usage history (owner, 2026-12-20: one history for cloud and computer; the Usage tab shows both, limits stay cloud-only); cloud usage still counts, including a chat's cloud turns after Move to cloud. The allowances are infrastructure spend reservations (VM time and model spend), which a computer turn never makes; the usage rollup (`recordTurnUsage`) counts `executor='device'` turns from the token counts the computer sends when it finalizes a content-free turn (chats that never reach the server are not counted).

- **Reads from other devices:** on by default for devices on the same account, with a read log; asking first is a choice, off by default (owner, 2026-12-31).
- **Opaque folder ids** on the server instead of paths and names (confirmed).
- **Existing chats are not migrated.** The owner is the only user today; chats already stored in the account stay as they are (labelled "stored in account") and can be deleted by the owner. Phase 5 shrinks to Move to cloud and Move to computer only.
- **Diagnostics are required** (the user: "something like Sentry"). See "Diagnostics" below.

## Diagnostics (proposal, for approval)

Today the desktop app has no native crash reporting: no `crashReporter`, no Sentry-style SDK (searched `packages/desktop`). It has `diagnostics.ts` (recent app events by name) and `reportAppEvent("page_crashed")` sent as a product event under the person's analytics choice. Main-process exceptions, GPU and utility crashes, runner-worker failures and update failures are not captured. Three layers, each content-free by construction:
1. **Automatic crash and error reports** (Sentry-like, `@sentry/electron`: JS errors in main and renderer plus native crashes as minidumps). Sent only when the person's "Share anonymous usage stats (counts and crashes)" choice allows it (the existing choice, `usage-choice.tsx`). Scrubbing in `beforeSend`: no message or exception text that can carry chat content (replace with error class and our own stack frames), home folder replaced by `~`, URLs without query or credentials, no request bodies, no breadcrumbs of console, fetch or DOM text, `sendDefaultPii` off, attachments off, user id is a random install id (never the account id, never the computer's name). Alternative considered: PostHog error tracking (already integrated) covers JS exceptions but cannot take native minidumps, so it cannot replace this for crashes; keep PostHog for product events. Vendor decision (user, 2026-12-02): no Sentry or other per-event vendor (no surprise bills); build it on Cloudflare, which the account already pays for. Design: Electron's built-in `crashReporter` posts native minidumps to a Worker route that writes them to R2 with a 30-day lifecycle rule; our own scrubbed JS error handler (no vendor SDK) posts small JSON events to the same Worker, which enforces a field allowlist and size caps, fingerprints by error class plus our own top stack frames, and upserts counts per fingerprint, version and OS into D1 (first/last seen, count). Source maps per release go to R2 and are applied when an issue is opened. Alerts reuse the owner email path (owner-alerts) on a new fingerprint or a spike. A small admin page lists issues. Native minidumps are symbolicated offline with the Electron release symbols (no native stackwalker in Workers); at this scale that is acceptable. Protection: a per-install token, rate limits and a Workers spending limit on the account. Capacity at 1,000 users (Cloudflare docs, fetched 2026-12-02): Workers Paid includes 10M requests, 30M CPU-ms, 10 GB R2 and 1M R2 writes, 50M D1 rows written and 5 GB D1 a month; even 100 events per user per day is about 3M requests a month. Do not use Workers Logs for this (its pricing changed on 2026-12-01).
2. **A local diagnostics log** on the computer (ring buffer of events and timings with no content: app version, OS, runner state, hop timings, error classes), visible in the app (Help > Diagnostics) and never sent by itself.
3. **A manual "Send diagnostics" bundle** for a failed local chat turn: built on the computer from the local log plus the turn's error class and timings, redacted by default, previewed before sending, and attached to a support request by the person. It carries no chat content unless the person adds it.
Open: whether crash reports default to on in the first-run privacy step (the current choice's default must be checked), retention of minidumps, and symbol upload in the release workflow.

### Built so far (2026-12-02, branch diagnostics-cf; see [../diagnostics.md](../diagnostics.md))

- **Built and tested locally:** the shared event schema, scrubber and fingerprint (`src/domain/diagnostics-event.ts`); the ingest, token, minidump and owner-only admin routes in the web Worker over D1 and R2 (`src/server/diagnostics/`); server-side reports from the web Worker and the edge executor (through `captureServerException` and `captureTurnFinished`); owner emails for a new fingerprint and a spike; source map lookup on the issue page (no upload pipeline); the desktop reporter (main-process errors, `render-process-gone`, `child-process-gone`, runner and update failures, the crash reporter, consent gate, bounded queue, local ring buffer, Help > Diagnostics). A real Electron forced renderer crash reached a local stand-in server as an event plus a minidump.
- **Not done:** nothing is deployed (D1, R2 and the token secret are staged config only); no source map upload at release; browser (`web-browser`) reporting; the "Send diagnostics" bundle (layer 3 above); the manual symbolication of minidumps.
- **Decided by building it:** the desktop reads the usage choice from the app page's localStorage (main cannot see it otherwise), so a change can take up to 30 seconds to apply; a minidump is a memory snapshot and can contain chat text, so it is the one report that is not content-free (consent, 30-day retention, no route serves it).

## Diagnostics phase and the web app (owner decision, 2026-12-02)

Diagnostics on Cloudflare is its own phase (after the local-first phase-0 spike) and covers BOTH the desktop app and the web app through one ingest Worker, D1 issue table, R2 store and admin page, distinguished by a `surface` field (`desktop-main`, `desktop-renderer`, `desktop-runner`, `web-browser`, `web-worker`).
- **Web today** (verified in `src/features/analytics/client.ts`): uncaught errors and unhandled rejections are captured as PostHog `$exception` events under the visitor's analytics choice; there are also `heap-watch.ts` and the diagnostic switches (Settings > Privacy). Nothing groups them, no source maps, no alerts.
- **Web target:** the same scrubbed event shape as the desktop (error class, our own top frames, route name without ids, app version, browser and OS family, a random install id), posted to the ingest Worker under the same analytics choice (the cookie banner's "Reject all" sends nothing). React error boundaries report their component stack names only. Source maps per web build go to R2 at deploy (the deploy script already builds with one build id).
- **Server side (web Worker and edge executor):** unhandled exceptions and failed turns report error class, route and build id only (never message text or user content) from the Workers themselves; no consent step is needed because no user content or identifier leaves the server, but the scrub and allowlist apply the same way.
- **PostHog:** stays for product analytics; once the new path is live, turn off `capture_exceptions` there to avoid double counting.

## Decision this document designs to (not re-argued here)

For a chat that runs on a computer (`agent_session.execution_place='device'`):

- The full content lives **only** in a local store on that computer, which is
  the single source of truth: messages, replies, tool calls and results,
  file-change previews, canvases, browser snapshots and screenshots,
  summaries, memory.
- The **server keeps a small metadata record**: chat id, project id, computer
  id, state, last-active time, chat number (`ytimesy-28`), a **neutral label**
  ("Chat on Het.local"; no title, folder name or path), plus computer and
  permission records and content-free counts and outcomes.
- A message sent from another device **transits** the server in a short queue
  and is deleted once the computer takes it.
- Web and phone read the chat **live from the computer** over its outbound
  socket while it is on; when it is off they show metadata only.
- **Move to cloud** is the moment content is uploaded to the account. Sends
  from the desktop app on the same computer never touch the server.
- The cloud Y² sees local threads as neutral metadata; a **computer Y²** reads
  them in full from the local store.
- An optional account-sync switch is discussed in section 10 (recommendation:
  defer).

---

## 1. Goals and non-goals

### Goals

1. One copy of a local chat, on the computer, readable without the server by
   the app on that computer. No second index that can disagree with it (the
   Codex-desktop lesson: a cloud list plus local files lost threads and
   context after crashes).
2. Content never at rest on ytimesy infrastructure for a device chat. The
   only content on the server is in-transit queue entries, and those are
   deleted on receipt.
3. The web and phone keep working while the computer is on, with the same
   chat view as today.
4. A crash, sleep, update or offline period never loses a chat or a
   half-finished turn.
5. Existing local chats can be brought home and purged from the server.

### Non-goals

- Not end-to-end encryption against ytimesy for live reads (the edge relays
  plaintext in memory; section 7).
- Not offline reading from the web app on another device (needs the computer).
- Not a sync engine. Account sync, if ever built, is a copy feature layered on
  top (section 10).
- Not changing cloud chats. They keep today's storage.
- Not changing the harness, prompts or model traffic. Hello tokens are
  unaffected (section 11).

### What "nothing about your local work is on our server" can and cannot honestly claim

Things that still touch ytimesy or third parties, even with this design:

| Thing | Where | Why it stays |
|---|---|---|
| Messages sent from another device | In-transit queue row (and attachment object) until the computer takes it, at most the TTL | There is no other way to deliver them to a computer that is not the sender |
| Live reads from web/phone | The edge relays the bytes in memory; nothing is stored | The page is on another machine |
| Metadata | chat id, project id, computer id and name, state, last-active, chat number, turn start/end times, durations, model id, token and cost counts, outcome | Needed for the sidebar, limits and health |
| Analytics counts | Event names and numbers (`turn_started`, `turn_finished`: `place: "device"`, runtime, outcome, duration) [V `src/server/services/turn-analytics.ts`] | Product health; content-free by schema |
| Crash and error reports | Server error text is redacted for home-folder paths only [V known-limitations "Privacy"]; other personal text inside an error message is not recognised | Must be tightened (section 7) |
| The model provider | Prompts and tool output go to the provider the user signed in to (their own login) | That is what a model call is |
| Git remote | Only when the user pushes or moves to cloud | The user's own git |
| Backups | The production database has daily dumps kept 35 days [V `docs/database-backups.md`]; a transit row or a pre-migration chat deleted today stays in a dump up to 35 days | Backup retention |
| Chats from before this change | Stay in the account until migrated (section 6) | History |
| Computer name | "Het.local" is shown in the neutral label | The user chose it; the user may rename it |

**Claims we can make, verbatim** (for the desktop settings page, the privacy
page and the launch copy):

1. "Chats you run on your computer are stored on your computer. ytimesy does
   not store their messages, replies, tool output, code changes, screenshots
   or canvases."
2. "When you open a local chat from the web or your phone, it is read live
   from your computer. ytimesy passes it through and does not store it."
3. "A message you send to a local chat from another device waits on our server
   only until your computer picks it up, then it is deleted. If your computer
   stays off, it expires after 7 days."
4. "ytimesy keeps a small record of each local chat: that it exists, which
   computer runs it, whether it is working, finished or waiting, when it was
   last active, and counts such as turns and tokens. The record has no title,
   folder, file name or text from the chat."
5. "Local chats are never used to train models."

Claims we must **not** make: "nothing leaves your computer" (the model
provider sees prompts), "we can never see your chats" (the relay carries live
reads), "deleted everywhere immediately" (backups, section above).

The claim wording in known-limitations ("Local chats are private from
analytics and training, not from ytimesy's servers") **[V]** becomes false for
new chats after phase 3 and stays true for unmigrated ones; both texts have to
be gated on the chat's `content_home` (section 3.3).

---

## 2. Today: where local chat content is stored and flows

### 2.1 Stores that hold a local chat's content now

Everything below is on the server for a device chat today **[V]**, unless
marked.

| What | Where | Code |
|---|---|---|
| The transcript (items) | `agent_session.items` (jsonb base) plus **`agent_session_item` rows**, one per item, mirrored by trigger; `items_base`, `items_len`, `items_rev`. `items_tail`/`items_tail_from` exist but are no longer written | `supabase/migrations/20261026100000_agent_session_item.sql`, `20261129240000_*`, `20261130090000_transcript_rows_source.sql`; `src/server/adapters/session-items-sql.ts` (`agent_session_effective_items`) |
| Append of a turn's items | `agent_session_append_items(session, from_position, items)` | `20261130000000_agent_session_append_items.sql` |
| A turn's items (by reference) | `api_turn.items` holds `{"from": <first item id>}` for `executor in ('durable-object','device')`; the chat's rows hold the items | `turnKeepsOwnItems` `src/server/adapters/api-turns.ts:255`; `src/server/adapters/turn-items-storage.ts` (`planItemsWrite`, `newTurnItemsColumn`) |
| Model history (messages) | `api_turn.messages` (jsonb base, up to 3 MB) plus **`api_turn_message` rows** from `messages_cut` on | `20261130100000_api_turn_message_rows.sql`; `api_turn_effective_messages` |
| Conversation points (recovery, "edit from here") | `recordConversationPoint` at every send; messages in private object storage (`messagesObject`), no transcript copy | `src/server/adapters/conversation-recovery.ts` (`recordConversationPoint`, `storeTurnMessages`, `storePointMessages`); `api-turns.ts:543` |
| Attachments (images, files, pasted text) | Private object storage (R2 or Supabase storage), item keeps metadata | `src/server/services/message-attachments.ts` (`storeMessageAttachments`); `src/server/adapters/checkpoints/storage.ts` (`uploadMessageAttachment`, `MAX_BYTES` 48 MB), `r2.ts` |
| Compacted context | `archiveContext` port writes the model's pre-compaction messages to the same storage | `turn-box-port-handlers.ts` `case "archiveContext"`; `src/server/adapters/context-archives.ts` |
| Canvases | items of `kind:'canvas'` in the transcript (html inline); revisions numbered by reading rows | `src/server/adapters/canvas-revisions.ts` (`savedCanvasRevision`), `canvas-read.ts` |
| File-change previews, commit/notice items | items (`fileChange`, `notice` with `changes`); built on the computer by `localTurnCommit` and sent in the checkpoint | `src/server/jobs/device-workspace.ts`, `device-turn-ports.ts` `commitSessionTurn` |
| Browser snapshots/screenshots | Tool output in the model messages and items (image parts); `ytimesy-browser` captures go to evidence storage only in cloud chats | `src/server/services/local-browser-tools.ts`; `agent-captures.ts` [I for the item shape] |
| Title | `agent_session.title`: first line of the first message, 48 chars, set by the send before the turn exists | `sessionTitleFromText` `src/domain/session-item.ts:716`; `claimChatForSend`, `titleUntitledAgentSession` `src/server/adapters/agent-sessions.ts` |
| Other content-bearing columns | `briefing`, `task_prompt`, `task_summary`, `selected_branch`, `base_branch`, `working_branch`, `device_folder` (required for the device place by `agent_session_device_placement`) | `AgentSessionRecord` `agent-sessions.ts`; `20261121200000_local_devices.sql` |
| Computer's allowed folders | `local_device.capabilities`: folder **name, path and GitHub `owner/name`** | `src/domain/local-capabilities.ts` (`deviceCapabilitiesSchema`) |
| Y² crew notes | In full for a local thread to its computer's Y² crew (`lastReply`, `lastRequest`, canvases, failure text); title-only to the cloud crew; both stored server-side | `noteCrewThread` `src/server/edge/y-squared-crew-service.ts:107`; `metadataOnlyCrewNote` `src/domain/y-squared-crew.ts:585`; `computerYSquaredFor` |
| Project trace | `recordCloudProjectReport` writes `project_trace.summary` and `area` derived from the task and the reply; the `cloudProjectReport` port is reachable from a device turn | `src/server/services/project-knowledge.ts:155`; `turn-box-port-handlers.ts` `case "cloudProjectReport"` [I whether a device turn's `runApiTurn` calls it; not traced] |
| Memory | `memory` port: `parts` (recall, receives `messages` and `items`), `recordSaved`, `afterTurn`. The save hook `runMemorySave` reads the chat's last user message from the server and may call a cloud model on the user's account route. `afterDeviceTurnSettled` does **not** run the save hook **[V]**, but the in-turn port is not overridden in `deviceTurnPorts` **[V]** and `runMemorySave` has no local-chat gate **[V]** | `turn-box-memory-port.ts`, `src/server/services/memory-jobs.ts:347`, `turn-box-edge-work.ts:199` |
| Queued sends while a turn runs | `agent_peer_inbox.queued_send` (the whole message item) | `src/server/adapters/queued-user-messages.ts` (`QueuedUserSend`) |
| Helper reports | `saveTaskResult` / `enqueueTaskEvent`, summary up to 200,000 characters, filed by the edge after a device turn | `device-turn-ports.ts` (`reportAtFinalize`); `afterDeviceTurnSettled` |
| Push approvals | `git_push_request`: owner, repo, branch, old and new commit ids | `deviceRefusedPush` port |
| Browser copy | The web page caches each opened chat's latest page in IndexedDB (up to 50 chats, 25 MB) | `src/features/sessions/chat-cache.ts`, `chat-cache-idb.ts` |
| Server-written items | The stale-turn sweep appends an `error` item to `agent_session.items` for a turn whose lease lapsed | `FAIL_STALE_TURNS_SQL` `api-turns.ts:~1956` |

What exists on the computer today **[V]**: `<userData>/local-chats.json`
(`LocalChatsStore`, `packages/desktop/src/local/store.ts`): device identity,
model keys (OS-keychain encrypted `Cipher`), picked folders, plan model lists.
**No chat content.** The runner journals tool calls "in memory: a device has no
database" (`withCommandJournal(memoryCommandJournal(), ...)` in
`src/server/jobs/device-runner.ts`). Git worktrees hold the code, not the chat.
`docs/local-execution.md` lists "whether a local chat's history is also
mirrored onto the computer" under "Not decided".

### 2.2 Data flow now

```mermaid
sequenceDiagram
  participant Page as Page (web, phone, or desktop window = same web app)
  participant Web as Web Worker (server fns)
  participant PG as Postgres
  participant R2 as Object storage
  participant Edge as Edge (Worker + socket)
  participant Run as Desktop runner (worker thread)
  participant Store as local-chats.json (keys, folders only)

  Page->>Web: send (server fn: claimChatForSend sets title)
  Web->>PG: enqueueApiTurn: user item rows, api_turn(messages), conversation point
  Web->>R2: attachments, point messages
  Run->>Edge: POST /box/v1/device/claim (poll 3 s, or wake())
  Edge->>PG: claimDeviceTurn (lease)
  Run->>Edge: history() reads items and messages
  loop each step
    Run->>Edge: progress items (socket, 500 ms)
    Run->>Edge: checkpoint messages and items
    Edge->>PG: checkpointApiTurn -> item rows, api_turn_message rows
  end
  Run->>Edge: finalize items and messages and report
  Edge->>PG: finalizeApiTurn, afterDeviceTurnSettled (files report, starts queued send)
  Edge-->>Page: noteChat to Y2 crew, user hub topics
  Page->>Web: read page / deltas (agentSessionPageForOwner, conversationUpdateSince)
  Web->>PG: agent_session_item rows
  Run-->>Store: keys, identity, folders only
```

Key facts behind the diagram **[V]**:

- The desktop window loads the **remote web app** (`loadURL(target)`,
  `DEFAULT_APP_URL = https://ytimesy.com`, `packages/desktop/src/main.ts`).
  Its data layer is the same server functions as a browser's. There is **no
  local data path** for the page today.
- There is **no standing device socket**. The runner heartbeats by HTTP every
  20 s (`REGISTER_EVERY_MS`), polls claim every 3 s (`DEFAULT_POLL_MS`) and
  claims at once on `wake()` (`device-runner.ts`; bridge method `wake()` in
  `src/domain/desktop-bridge.ts`). A socket exists only while a turn runs
  (`TurnBoxTurnSession.openSocket`, `src/server/jobs/turn-box-client.ts`) and
  ends in the edge Worker, not a Durable Object (`src/server/edge/turn-box-socket.ts`).
- `runDeviceTurn` runs the real `runBoxTurn` over a `TurnBoxTurnSession`
  (`history`, `checkpoint`, `publishProgress`, `finalize`, `port`, `renew`,
  `reserve`); `deviceTurnPorts` = `boxTurnPorts(session)` plus local overrides
  (`device-turn-ports.ts`). That session class is the seam this design swaps
  (section 3.4).
- A stale device turn is **requeued for the same device** with its saved
  progress after 45 s without heartbeat (`REQUEUE_STALE_BOX_TURNS_SQL`,
  "never handed to anyone else"), and the device resumes from the **server's**
  copy of the messages. This is the crash recovery that needs a local
  replacement.
- Web reads: `agentSessionPageForOwner` / `openPageForOwner` page by turns
  from `agent_session_item` (`transcript-page-sql.ts`,
  `src/domain/transcript-page.ts`: 4 turns open page, 256 KB page bytes);
  `conversationSnapshot` / `conversationUpdateSince` send deltas by
  `agent_session_item.rev`; the live socket is
  `src/server/sockets/live-progress-socket.ts`; the user hub carries only
  changed topics, never content (`user-hub-notes.ts`).
- Move to cloud today flips a row (`placeChatInCloud` sets
  `execution_place='cloud'`, device null) because the history is already in
  the account; Move to computer keeps the cloud transcript
  (`moveChatToDevice`; local-execution.md "past cloud turns stay").

### 2.3 What is harder than it sounds (in today's code)

1. **The server writes the transcript on its own.** Besides the runner's
   checkpoints: the send (`enqueueApiTurn` inserts the user item and the
   conversation point in one transaction), the title, queued-send delivery
   (`startQueuedUserTurn`), the stale-turn sweep that appends an error item,
   tool-call journals (`commandReceipt` port), and held helper reports. Each
   must either stop for device chats or move to the computer.
2. **Many readers assume the whole transcript is in Postgres**: page and delta
   SQL, `threadExtras` (counts, `last_user_at`, `may_have_changed` computed by
   scanning item rows, `src/server/adapters/y-settled-facts.ts`),
   `savedCanvasRevision`, `sessionHoldsUserMessage`, conversation recovery
   (`conversationPoint` and `transcriptBefore`), memory save, `crew-facts`,
   `descendantTokenUsageItemsForOwner`, background-command item scans, the
   sidebar's `unused` test (`title='New session'` and no item rows).
3. **`afterDeviceTurnSettled` is server logic that must move.** It files a
   helper's report and wakes its lead and starts the chat's next queued
   message (`turn-box-edge-work.ts:199`). Under local-first the lead is on the
   same computer; this becomes a local operation.
4. **The model's history is rebuilt from the server each turn** (`history()`).
   Locally it is a local read, but the tool-call journal is in memory only, so
   a crash today relies on the server's note "uncertain tool calls were not
   replayed".
5. **The desktop page cannot render without the network** (remote origin;
   `offline.html` is shown). A local store alone does not give offline reading
   (section 3.5).
6. **Titles and folder names are required fields.** `agent_session.title` is a
   sentinel (`'New session'`) the sidebar uses for "unused chat"; the
   `agent_session_device_placement` check requires `device_folder` not null;
   `local_device.capabilities` carries folder names, paths and repo names.
7. **Several content paths are not obviously gated**: `memory` and
   `cloudProjectReport` ports (see table), `analytics` port properties from the
   runner, the crew notes (title is content-derived even in the
   metadata-only note).

---

## 3. Target architecture

### 3.1 Principles

1. The local store is written **before** anything else learns of a change
   (write-ahead). The server only ever hears a derived, content-free summary.
2. **One writer**: the runner worker thread of the desktop app owns the file.
   The main process and the page reach it through it (section 3.2).
3. Everything the server needs about a local chat fits in one metadata record
   and two event kinds (state and usage).
4. The server **refuses** to store device-chat content (a database invariant,
   section 3.3), so a missed path fails loudly in tests instead of leaking.
5. Local reads and live reads return the **same view model** (`PublicCodexSession`
   pages and deltas) so the chat UI does not fork.

### 3.2 The local store

**Engine.** SQLite through `node:sqlite` (`DatabaseSync`) in the runner
worker. `src/local-sessions/sqlite.ts` already uses it as an optional reader
(needs Node 22.13+) **[V]**; the desktop pins Electron 44.13.3
(`packages/desktop/package.json`) **[V]**, which embeds Node 24.24.0 and
SQLite 3.54.1 (with FTS5). **[spike: loads and works in the packaged macOS
build in main, a worker_thread and a utilityProcess; +2.1 ms cold start; no
ASAR unpack needed (the DB lives in `userData`); Windows and Linux not run]**.
Fallback not needed; if ever wanted, `better-sqlite3-multiple-ciphers` ships
N-API prebuilds that load in Electron 44 and 45 without a rebuild.
Alternatives rejected: JSON/NDJSON files per chat (no atomic multi-row update,
no index for paging, the very thing that loses threads); IndexedDB in the
renderer (the renderer crashes on large chats, `crash-recovery.ts` **[V]**).

**Location.** `<userData>/chats/<accountId>/chats.db` (+ `-wal`, `-shm`) and
`<userData>/chats/<accountId>/blobs/<aa>/<sha256>` for attachments,
screenshots and large tool output. One database per signed-in account, so a
second account on the same computer never sees the first's chats. File mode
0600, directory 0700. The existing `local-chats.json` is unchanged (keys,
identity).

**Pragmas.** `journal_mode=WAL`, `foreign_keys=ON`, `synchronous=NORMAL` for
streaming progress and `synchronous=FULL` **with `fullfsync=1`** for the writes
that end a step or a turn (checkpoint, finalize, message receipt) **[spike: on
macOS plain FULL is not power-loss durable and is as fast as NORMAL; fullfsync
costs about 4.4 ms per commit (p99 8 ms); kill -9 never loses a committed
transaction in any setting]**; `busy_timeout=5000`;
`wal_autocheckpoint=1000`. `user_version` carries the schema version;
forward-only migrations run inside a transaction after a backup copy
(`VACUUM INTO`).

**Schema sketch** (items keep the existing `SessionItem` JSON and the
per-row `rev` so the page, delta and detail logic from
`agent_session_item` ports directly):

```sql
create table chat (
  id text primary key,                 -- same uuid as agent_session.id (identity is preserved)
  user_id text not null,
  project_id text not null,
  device_id text not null,
  parent_id text,                      -- helper / side chat lead
  role text,                           -- null | 'y2' | helper role
  number integer,                      -- thread number, mirrors the server
  title text not null default '',      -- local-only; never sent
  folder text, base_branch text, branch text,   -- local-only
  model_id text, settings text,        -- json
  state text not null,                 -- idle|running|waiting|finished|failed
  waiting_on text,
  items_rev integer not null default 0,
  created_at integer not null, last_active_at integer not null,
  archived_at integer,
  server_state_rev integer not null default 0,  -- last state the server acknowledged
  sync text not null default 'none'    -- none|account (reserved for section 10)
);
create table item (
  chat_id text not null references chat(id) on delete cascade,
  position integer not null,
  item_id text, kind text, starts_turn integer not null,
  item text not null,                  -- SessionItem json
  rev integer not null,
  primary key (chat_id, position)
);
create index item_turn_start on item(chat_id, position) where starts_turn;
create index item_item_id on item(chat_id, item_id);
create table turn (
  id text primary key, chat_id text not null references chat(id) on delete cascade,
  state text not null,                 -- queued|running|completed|failed|cancelled
  first_item_id text, model_id text, route text,
  run_attempts integer not null default 0,
  owner_epoch text,                    -- process start id; differs after a crash
  started_at integer, ended_at integer,
  tokens_in integer, tokens_out integer, cost_micro integer,
  error_class text, cancel_requested integer not null default 0
);
create table message (                 -- model history, like api_turn_message
  chat_id text not null, position integer not null, turn_id text not null,
  message text not null, primary key (chat_id, position)
);
create table tool_journal (            -- replaces memoryCommandJournal(); survives a crash
  turn_id text not null, call_id text not null, status text not null,
  result text, primary key (turn_id, call_id)
);
create table blob (hash text primary key, bytes integer not null, mime text, refs integer not null);
create table item_blob (chat_id text, item_id text, hash text, primary key(chat_id,item_id,hash));
create table receipt (message_id text primary key, chat_id text not null, received_at integer);  -- transit dedupe
create table outbox (id integer primary key autoincrement, kind text not null, body text not null, created_at integer not null); -- unacknowledged metadata
create table crew_note (y2_chat_id text, thread_id text, note text, updated_at integer, primary key (y2_chat_id, thread_id)); -- computer Y2's crew
create table memory_note (...);        -- computer-local memory (decision in section 10)
```

The conversation points ("edit from here") become a local `point(chat_id,
user_message_id, message_position, code_ref)` table: the point is "messages
up to position N plus the worktree commit at that turn", both local.

**Encryption at rest.** Options:

| Option | What it gives | Cost | Verdict |
|---|---|---|---|
| A. None in the app; rely on OS disk encryption (FileVault, BitLocker, LUKS); show one line in Settings and a warning if disk encryption is detected off [I: `fdesetup status` on macOS, `manage-bde` on Windows] | A stolen locked laptop is protected as well as everything else on it | None. A malware process running as the user reads the database either way (it can also ask the keychain) | **Recommended for v1** |
| B. Field-level: encrypt `item.item`, `message.message` and blobs with a data key wrapped by `safeStorage` (the existing `Cipher` in `store.ts`) and by a recovery key | Protects a copied database file (Time Machine, cloud-synced home) | no SQL text search over items (in-memory index instead); a lost or reset keychain makes the history **unreadable** without the recovery key; Linux without a keyring is obfuscation only **[V known-limitations]**. **[spike: 5 to 25 percent write cost, 2,000-item thread opens in 24 ms vs 12 ms; no prompt for the creating signed app; recovery key tested; `safeStorage` sync API is deprecated in Electron 45, use the async forms]** | **v1, on by default (owner decision)** |
| C. SQLCipher (whole file, `better-sqlite3-multiple-ciphers`) | Same protection as B plus hidden metadata and SQL FTS5 **[spike: query 0.06 ms; open 2,000 thread 52 ms (SQLCipher) or 26 ms (ChaCha20); passphrase mode costs a 141 ms KDF, use a raw key]** | One N-API `.node` per platform (2.3 to 3.3 MB, no rebuild), unpacked from asar, signed on the update path; leaves `node:sqlite` | The swap if full-text search over all chats or metadata hiding is required; keep the store interface narrow |

**Size and retention.** Measured anchors **[V from migration comments]**: a
6,865-item chat is 13 MB of jsonb, and one chat reached 100,000 items; a
turn's messages up to 3 MB. Working estimate **[I]**: 1 to 5 MB per ordinary
chat, so 500 chats is about 0.5 to 2.5 GB before screenshots (blobs are
content-addressed and reference-counted). Retention default: **keep until the
user deletes**; Settings shows the store size per project and a "Free up space"
action (drop blobs of archived chats, vacuum). No automatic deletion in v1
(surprise deletion is a vanished thread).

**Backup and export.** (1) Rolling local snapshots: `VACUUM INTO
backups/chats-YYYYMMDD.db`, daily while the app runs, keep 3, taken after
`integrity_check` passes. (2) "Export chat" (zip: `chat.json`, `items.ndjson`,
blobs, a readable `chat.md`) and "Export all". (3) Time Machine and similar
copy `<userData>`; the privacy page says so. (4) Uninstall: Windows NSIS can
show a prompt; **macOS drag-to-trash cannot be intercepted**, so the honest
position is "history stays in `~/Library/Application Support/ytimesy` until you
delete it; Settings has *Delete all local chat data*".

**Who talks to the store.** The runner worker owns the file; the main process
and the page reach it through new bridge calls (next section). A second app
window is the same process (the app takes a single-instance lock,
`app.requestSingleInstanceLock()` in `main.ts:136` **[V]**), so there is one
writer.

### 3.3 The metadata record on the server

Principle: reuse `agent_session` as the record, strip what is content, and add
one switch. A new table would duplicate every join that already works (sidebar,
Y² set, limits).

Sketch, **additive** (no migration was run; names provisional):

```sql
-- 1. Where the content lives. Existing rows default to 'account'.
alter table public.agent_session
  add column content_home text not null default 'account'
    check (content_home in ('account','device')),
  add column last_active_at timestamptz,
  add column first_send_at timestamptz;          -- replaces the title='New session' sentinel for device chats

-- 2. A device chat needs no folder on the server.
alter table public.agent_session drop constraint agent_session_device_placement;
alter table public.agent_session add constraint agent_session_device_placement
  check (execution_place = 'cloud' or device_id is not null or device_folder is not null);
-- (device_id may become null when a computer is removed; the old check relied on the folder)

-- 3. Defence in depth: the server refuses content rows for a device chat.
create function public.refuse_device_content() returns trigger language plpgsql as $$
begin
  if exists (select 1 from public.agent_session s where s.id = new.session_id and s.content_home = 'device')
  then raise exception 'device chat content is not stored here' using errcode = 'P0001'; end if;
  return new; end $$;
create trigger agent_session_item_no_device before insert on public.agent_session_item
  for each row execute function public.refuse_device_content();
-- same trigger on api_turn_message, agent_peer_inbox rows with queued_send for device chats
-- (the transit queue uses its own table), project_trace, conversation point tables.

-- 4. Transit queue (section 3.6).
create table public.local_chat_inbox (
  id uuid primary key, user_id text not null references public.auth_user(id) on delete cascade,
  device_id uuid not null references public.local_device(id) on delete cascade,
  chat_id uuid not null, message_id text not null,
  sealed bytea not null,                 -- sealed to the computer's public key
  attachments jsonb,                     -- object keys only, deleted with the row
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  unique (chat_id, message_id));
create index on public.local_chat_inbox (device_id, created_at);

-- 5. Deletes that must reach a computer that is off.
create table public.local_chat_tombstone (
  device_id uuid not null, chat_id uuid not null, created_at timestamptz not null default now(),
  primary key (device_id, chat_id));

-- 6. A key for sealing (section 3.6).
alter table public.local_device add column public_key text;   -- X25519, base64
```

What the record holds for a device chat: `id`, `user_id`, `project_id`,
`device_id`, `execution_place='device'`, `content_home='device'`,
`turn_status` and `waiting_on` (the state, now **written by the runner's state
event**, not derived by a trigger from items: the existing trigger
`agent_session_waiting_on` reads items **[V migration 20261026110000]**),
`thread_number`, `last_active_at`, `created_at`, `updated_at`,
`archived_at`, `parent_session_id`, `chat_role`, `listed_model_id`.
`title` is set to the **neutral label** (`"Chat on " || local_device.name`,
refreshed when the computer is renamed); `briefing`, `task_prompt`,
`task_summary`, `selected_branch`, `base_branch`, `working_branch`,
`device_folder`, `items`, `items_tail` are null or empty. `api_turn` keeps one
slim row per turn (`state`, `lease_id`, `heartbeat_at`, `device_id`, timings,
`run_attempts`) with `messages` and `items` as `'[]'` and `settings` reduced to
non-content fields. Usage rows (`recordTurnUsage`, `reserve`) already carry
numbers only **[V]**.

Also required **[I]**:

- `local_device.capabilities`: drop `folders[].path` and `folders[].name` from
  what the heartbeat sends; keep `repo` only where a feature needs it
  (Move to computer matches a cloud chat's repo to a computer's folder,
  `moveChatToDevice`). Replace with opaque `folderId` plus the GitHub
  `owner/name` (which the server already knows as the project's repo), and
  decide separately whether the repo name is acceptable (it is the project's
  own repo; no other folder facts). A web "start a chat here" then picks a
  folder by project, not by path.
- `crewRowTitle` and the crew note's `title` use the neutral label for device
  chats.
- Server error text: a stricter redaction or no text for device turns
  (`failure-detail.ts` and `redactErrorText`; see section 7).

### 3.4 Turn lifecycle under local-first

**Who owns turn state.** The computer. The `turn` table is authoritative for
step and message history; the server's `api_turn` row is a **presence and
accounting record** (is a runner alive for this turn, how many tokens, may it
continue) and the cancel/lease channel.

**Seam.** `runBoxTurn` talks to a `TurnBoxTurnSession`
(`history`, `checkpoint`, `publishProgress`, `finalize`, `port`, `renew`,
`reserve`, `cancelRequested`) **[V]**. Add `LocalTurnSession` implementing the
same surface:

| Session method | Today (edge) | Local-first |
|---|---|---|
| `history()` | `POST /box/v1/history`, items + messages | local read of `item` and `message` |
| `publishProgress(items)` | socket `progress`, 500 ms | local `item` upsert (fast, `synchronous=NORMAL`) and a **live frame** to any open viewer; server gets nothing |
| `checkpoint(messages, items)` | `checkpointApiTurn` -> item rows, `api_turn_message` rows | one local transaction (`synchronous=FULL`): items, messages, tool journal; then an outbox `state` event if state changed |
| `finalize(state, items, report)` | `finalizeApiTurn`, `afterDeviceTurnSettled` | local transaction; outbox `finalize{state, counts}`; helper report and queued next message handled locally |
| `renew()` | socket `renew` (lease, Stop in the answer) | keep: heartbeat to the server for presence and to receive `cancel` and `lease-lost`; no content |
| `reserve(tokens)` | `reserve` | keep (numbers only) |
| `port(op, args)` | `POST /box/v1/port` | per-op: local, or kept to the server (table below) |

Because the session is already the abstraction `edgeTurnDeps(session, ports,
run)` builds on **[V `device-runner.ts`]**, the harness loop does not change.

**What the edge no longer receives** (section 2.1 stores, per box endpoint
`TURN_BOX_PATHS` **[V `src/domain/turn-box-protocol.ts`]**):

| Endpoint / port | Local-first |
|---|---|
| `checkpoint`, `progress`, `history` | **Gone** for device chats |
| `finalize` | Becomes `{state, itemCount, tokens, cost, errorClass}`; no items, messages, report text |
| `claim` | Only for transit-queue deliveries (remote sends); push instead of poll (below) |
| `renew`, `reserve`, `cancel`, `register`, `socket` | Kept; content-free |
| `archiveContext` | Local (`blob`) |
| `cloudProjectReport` | **Refused** for device chats (or a local project note) |
| `memory` (`parts`, `recordSaved`, `afterTurn`) | Refused for device chats in v1; local memory (section 4) |
| `conversationPointCodeRef`, `ensureCodePoint` | Local point table; the code point is the local commit |
| `saveTaskResult`, `enqueueTaskEvent`, `releaseHeldTaskEvents`, `peerThread`, `peerSend`, `peerInboxRead/Accept`, `commandReceipt`, `canvasRevision`, `subagent` (opens, starts and records helpers), `helperStep`, `helperMemory`, `ySquared` | Local: helpers and peers of a device chat are all on the same computer. The server keeps only the child's metadata row and counts |
| `saveSessionDerivedValue`, `savePreparedCheckoutDirectory`, `projectDerivedValue`, `verificationBaseline` | Local (they hold paths and derived content) [I: audit each] |
| `deviceProjectSecrets`, `deviceSaveSecret` | **Stay**: project and account secrets are account data the user stored on purpose, not chat content |
| `deviceModels`, `devicePlacement`, `deviceAdopted` | Stay (no content; `devicePlacement` stops returning `folder`) |
| `deviceRefusedPush`, `deviceMarkPushRequested`, `pushNotices` | Stay (repo and branch are what a push request is); the branch name is content-ish: use the opaque `ytimesy/local-<8>` branch only [V `localChatBranch`] |
| `analytics` | Stay with an allow-list (`src/domain/local-chat-analytics.test.ts` **[V]** pins a schema that drops other properties; the schema module itself was not located) |
| `userHubNote`, `crewWaiting` | Stay, content-free (topics; waiting state) |
| `modelConnection`, `codexAuth`, `codexSelection`, `subscriptionAccount`, `harnessVariant`, `pluginSkill*`, `projectYMode`, `importedSessions`, `mcpListing`, `mcpCall` | Unchanged; they do not carry chat text |

**Two start paths.**

1. *Same-computer send (local fast path).* The page calls a new bridge method
   `chats.send({chatId, text, attachments})`. The runner worker, in one local
   transaction, appends the user item and a `turn` row, starts the turn, and
   puts a `turn-start` event (chat id, turn id, model route id, state=running)
   in the outbox. The outbox sender registers it with the server in parallel
   and receives the lease. **No message text is sent.** If the server is
   unreachable the turn still runs; the outbox flushes later, and the server
   shows the chat as "working" late.
2. *Remote send (web, phone, another computer).* The server function writes a
   `local_chat_inbox` row (sealed), a slim `api_turn` row (queued) and sets
   `turn_status`; the computer takes it (below); the runner treats it exactly
   like path 1 from the receipt on.

**Compatibility with the `first-word` branch** (local fast path, register in
parallel, server push instead of claim polling; the branch has no commits yet
**[V `git log first-word`]**, so this is a direction, not code):

- Their **local fast path is path 1 here**. The only change is what persists
  the send: they presumably still write through `enqueueApiTurn` and the server
  function (`claimChatForSend`, user item rows, conversation point); this
  design replaces that write with the local transaction. Ask them to keep the
  fast path behind one entry point (`startLocalTurn(chatId, send)` in the
  runner) so phase 2 swaps persistence without touching the start logic.
- "Register with the server in parallel" must carry **metadata only**
  (`chatId`, `turnId`, route id, state). If it carries the message, phase 3 has
  to remove it again.
- **Server push** replaces claim polling. Under local-first the push channel
  is also the **live-read channel** (section 3.5), so it should be one standing
  socket per computer, not two. Their push message for a remote send carries
  only "inbox has row N"; the computer then pulls the sealed payload and acks.
- `wake()` (bridge, `desktop-bridge.ts`) is superseded by path 1.
- Their latency gain (no server round trip before the first token) is
  preserved and extended: `history()` becomes a local read.

**Leases.** Keep `lease_id` and heartbeat as presence only. Today the lease
makes the server the arbiter between two runners **[V]**; a device chat is
pinned to one computer, so the only arbiter needed is the local `owner_epoch`
(a fresh random id per runner process; a turn whose `owner_epoch` differs from
the live one is orphaned). The server's stale-turn sweeps must stop writing
content for device chats: `REQUEUE_STALE_BOX_TURNS_SQL` no longer requeues
(there is no progress to resume from on the server) and `FAIL_STALE_TURNS_SQL`
no longer appends an error **item** (**[V]** it does today); both only flip
metadata to `offline` or `interrupted`, and the computer reconciles on
reconnect.

**Cancellation.** From the desktop: in-process abort of the turn, state event
to the server. From web/phone: the server sets `cancel_requested`; the runner
learns it from the standing socket (push) and, as fallback, from the `renew`
answer ("cancel", as today **[V]**).

**Crash and sleep recovery without a server copy.** On runner start: for each
`turn` in `running` whose `owner_epoch` is not this process: (a) if
`run_attempts` below the limit (reuse `MAX_BOX_TURN_TAKEOVERS = 10`
**[V]**), resume from the last checkpoint: messages and items are in the
store; calls in `tool_journal` marked started-but-unfinished are **not
replayed**, they become a visible "interrupted" tool result (same wording as
the server's "uncertain tool calls were not replayed"); (b) else mark the turn
failed with the error item written **locally** and a state event queued. Sleep
is the same path: the model stream breaks, the turn resumes on wake, the
server shows `offline` after 45 s of missing heartbeats. **[spike: proven with
kill -9 at every write boundary of a scripted turn (before BEGIN, before
COMMIT, after COMMIT), 160 random kills and truncated WAL tails: no acked loss,
integrity ok, checkpoint all-or-nothing, started tool calls become interrupted
items; power loss not simulated]**

**Notifications.** State changes reach other devices as user-hub topics
(`noteUserHub`, content-free **[V]**) after the state event; the web tab then
re-reads metadata (and live content if open). The OS notification for a
finished chat is raised by the app on that computer (`packages/desktop/src/main.ts`
uses `Notification` **[V]**). Browser notifications for open tabs exist
(`src/features/app/safe-notification.ts` **[V]**); there is no web push to
closed tabs in the code **[V grep]**, so none is promised. A notification text
for a local chat must be the neutral label, never the title.

### 3.5 Live fetch: web or phone reads a chat from the computer

**Transport.** One **standing, hibernatable WebSocket per computer** to a
`DeviceHub` Durable Object keyed by device id (needed because a Worker
isolate cannot be addressed by another request; the per-turn socket today
ends in the Worker precisely to avoid DO wall-time billing, `turn-box-socket.ts`
header **[V]**, so a *hibernating* DO socket that costs nothing idle is the
requirement **[?: confirm hibernation billing in a spike]**). The computer
opens it at startup with its device identity (`ytdi1...`, scoped to user and
device **[V]**) and keeps it with a 30 s ping. The same socket carries the
first-word push and the cancel signal, and replaces the 20 s HTTP heartbeat for
presence (`last_seen_at` written when the socket opens, closes and every few
minutes). **[spike, local emulation: hibernates after idle and wakes with the
socket intact; the runtime's ping auto-response runs no code and is not billed;
`getWebSocketAutoResponseTimestamp` gives liveness. Protocol rules found:
frames of 256 KB (hard cap 32 MiB, over it the socket closes 1009); a 4-frame
credit window bounds hub memory (1 MB vs 17 MB for a slow viewer); an explicit
terminal frame is required because a truncated HTTP stream otherwise looks
complete; `webSocketClose` must fail in-flight requests and never echo 1006;
the device client needs its own liveness watchdog and must not rely on a
server-initiated close completing. Cost: idle connection about $0 at 1,000
computers and about $1 at 10,000; readers cost about $0.0016 per reader-hour;
today's 20 s heartbeat plus 3 s claim is about $324 and 383 db qps at 1,000
computers, the first-word long poll about $82 but 1,050 db qps.]**

**Request path.** Browser -> web Worker server function (session cookie,
`requireUser`) -> checks `agent_session.user_id`, `device_id`,
`content_home='device'`, the computer's `remote_reads` setting (below) ->
`DeviceHub.fetch({reqId, op, args, user, chat, exp, sig})` -> frame to the
computer -> frames back -> streamed to the browser. The request envelope is
signed by the edge key (the key family that signs `ytdi1` grants,
`turn-box-grant.ts` **[V]**); the computer verifies signature, expiry (60 s),
that `user` equals the account the store belongs to, and that `chat` is in its
store with that user, before reading. A compromised hub cannot widen scope
beyond what the edge signed.

**Operations** (each mirrors an existing server read, so the web view model is
unchanged):

| Op | Mirrors | Notes |
|---|---|---|
| `chat.page {chatId, turns, beforeId?}` | `agentSessionPageForOwner`, `openPageForOwner` | the page logic in `src/domain/transcript-page.ts` (`transcriptPageBefore`, `latestTranscriptPage`) is shared domain code **[V]** and runs on local rows |
| `chat.since {chatId, rev}` | `conversationUpdateSince` | by `item.rev`, same delta shape |
| `chat.subscribe {chatId, rev}` | live progress socket | pushes `delta` frames (coalesced at `TURN_BOX_PROGRESS_EVERY_MS` = 500 ms **[V]**) while the viewer socket is open |
| `item.detail {chatId, itemId}` | `sessionItemDetailForOwner` | lazy whole-item read |
| `blob.get {hash, range?}` | attachment download | chunked, 256 KB frames |
| `canvas.read`, `files.list`, `files.read` | `latestCanvasForOwner`; the Files tab (today only in the app: `chat-files.ts`, 20,000 files, 512 KB per file **[V]**) | files come from the worktree, not the store |
| `list.titles {chatIds}` | sidebar | titles for a project's local chats, one call per computer |
| `chat.stop {chatId}` | stop | |

**Pagination, deltas, backpressure.** Pages follow today's turn-based pages
(4 turns open page, 256 KB per page **[V constants]**). The viewer acks each
frame group; the hub holds no buffer beyond one window of 4 frames, and if a
viewer falls behind it drops the stream and the client resyncs with
`chat.since(rev)`. Caps: 8 concurrent live requests per computer, 4 MB per
response, 10 s first-byte timeout (shown as "your computer is slow to
answer"), 60 s idle timeout on a subscription.

**Auth and consent** (a stolen web session is the main new exposure; threat
model in section 7):

1. A per-computer setting **"Let my other devices use chats here"**
   (`local_device.remote_reads`, and a copy on the computer), **on by
   default**. Off stops seeing, messaging and stopping chats from every other
   device, at once. It is turned on **only from the app on that computer**,
   like `remote_starts`; off works from anywhere.
2. **A device signed in to the same account is let in with no question**
   (owner, 2026-12-31; until then each new browser session was asked about on
   the computer and again after 30 days, which failed exactly when nobody was
   there). The consequence is accepted: whoever gets into the account can see
   and message the chats of a computer that is on. **"Ask before a new device
   can use chats here"**, off by default and kept only on the computer, brings
   the question back: once per browser session, no answer in 60 s is a no, an
   Allow does not run out. Turning it on starts over, so every device is new.
   Starting NEW chats stays behind its own setting, off by default.
3. A computer-side log of recent reads ("read from Safari on iPhone, 14:02")
   in Settings, and an OS notification on the first read of a session.

**What the web shows when the computer is off.** Metadata only: the neutral
label, project, last-active time, last known state, "Your computer
*Het.local* is offline. Turn it on to read this chat", and the composer
(queues a send, section 3.6). Titles show the neutral label; when the
computer is on, the page upgrades the label to the real title through
`list.titles` **as a text swap in the same single-line, truncated slot**, so
no layout shift happens on hydrate (the repo's no-snap-first-paint rule **[V
memory note]**): the server-rendered first paint is always the neutral label.
The browser chat cache (`chat-cache-idb.ts`) must **not** persist device-chat
pages (memory only), or it would keep content on the web device after the
computer is closed.

**What the desktop shows.** For device chats the page uses the bridge
(`window.ytimesyDesktop.chats.*`: `list`, `page`, `since`, `detail`, `blob`,
`send`, `stop`, `subscribe`) instead of server functions; no standing socket
is involved. Important limit: the window still loads the web origin, so
**reading a local chat with no network at all is not possible** until the shell
is cached (a service-worker or bundled-asset shell, a separate piece of work,
section 9 risk 1). Local-first removes the server from the *data* path, not the
*code* path.

### 3.6 The transit queue and its deletion guarantee

Entries: `local_chat_inbox` (message payload sealed to the target computer's
public key) and the attachment objects it references (stored under
`inbox/<deviceId>/<rowId>/`, same private storage as `uploadMessageAttachment`
**[V]**).

Flow: server function seals the message (an X25519 sealed box to
`local_device.public_key`, a key the app generates at pairing and keeps in the
keychain; format `0x01 | epk | nonce | AES-256-GCM`, key from HKDF-SHA256 over
the ECDH secret, AAD binds device, chat and message ids; **[spike: byte-identical
between workerd WebCrypto and node:crypto, RFC 7748 and 5869 vectors pass, 61
bytes overhead]**; attachments are encrypted client-side with the content key
inside the sealed payload) -> inserts row -> pushes `inbox` over the standing socket (or the
computer finds it at its next connect) -> computer **writes the message to its
store first, then acks** `{rowId}` -> the server deletes the row and the
attachment objects in one handler (`delete ... returning`, then object
deletes; a failed object delete is retried by the sweeper).

Guarantees:

1. **At-least-once with dedupe.** Redelivery after a lost ack is harmless:
   `receipt.message_id` is unique locally.
2. **Deleted on ack**, not on read. Until the ack the row survives a server or
   app crash.
3. **TTL 7 days** (`expires_at`): a sweeper deletes expired rows and objects
   and tells the sender "not delivered"; an R2 lifecycle rule on the `inbox/`
   prefix is the backstop **[I: confirm R2 lifecycle in the account]**.
4. **Never readable at rest**: sealed to the computer's key. The web Worker
   sees plaintext in memory while sealing (not an end-to-end claim).
5. **Removal of a computer** deletes its inbox rows and objects (`on delete
   cascade` plus an object sweep).
6. **Monitoring**: an alert if any row is older than TTL; counts only, never
   content, in logs.
7. **Backups** keep deleted rows up to 35 days (section 1); say so.

Sending while the computer is off is allowed (it waits, as today **[V
known-limitations]**), with the composer line "Your computer is off. This
message will wait up to 7 days."

### 3.7 Y², memory, search on the computer

- **Cloud Y²**: reads only metadata (neutral label, state, waiting-on),
  unchanged mechanism (`metadataOnlyCrewNote`), with the title field replaced
  by the neutral label.
- **Computer Y²**: its tools (`threads`, `thread`, `settled_threads`,
  `message_thread`, `start_thread`, `read_canvas`, ...) go through the
  `ySquared` port to the edge today (`ySquaredPort`,
  `turn-box-y-squared-port.ts`) and its crew is stored in the server crew
  tables keyed by the Y² chat id **[V `y-squared-crew-service.ts`]**. Both move
  to the computer: the port handler reads the local store, the crew is the
  local `crew_note` table. The "wakes" (a thread settled) become local events.
- **Memory**: see section 10 (recommendation: no account memory writes or
  query-bearing reads for device chats in v1; read the account memory *index*
  down to the computer and recall locally; the agent's explicit saves go to a
  computer-local memory folder).
- **Search**: there is no server-side chat search in the code **[V grep]**;
  local full-text search is a later feature. With field-level encryption it is
  an in-memory index built in the background at launch **[spike: 30,000 items
  (169 MB) 3.6 s, +75 MB, 0.0001 ms per query]**; a blind-token index in the file
  was rejected (7x slower writes, leaks frequencies). Whole-file SQLCipher gives
  FTS5 directly if search over all chats becomes a requirement.

---

## 4. Every consumer that reads content today

| Consumer | Reads now | Under local-first | Risk / note |
|---|---|---|---|
| Sidebar titles | `agent_session.title` via `listSidebarAgentSessions` | Server returns the neutral label; the computer's own app shows the local title; web upgrades via `list.titles` while the computer is on | no-snap: first paint is the neutral label. `claimChatForSend` must not title a device chat |
| Sidebar "unused" / "starting" | `title='New session'` and absence of item rows; `api_turn` rows | `first_send_at`, turn rows | A chat opened but never used needs a flag, not a title sentinel |
| Web chat view | `agentSessionPageForOwner`, `conversationUpdateSince`, `sessionItemDetailForOwner`, live socket | Live fetch ops (3.5), same view model | Offline: metadata card |
| Desktop chat view | Same server functions | Bridge to the store | Page data layer must branch on `content_home` (hard problem 1) |
| Browser chat cache | `chat-cache.ts` IndexedDB | Not for device chats | Else content outlives the session |
| Cloud Y² | Crew rows (title, state, waiting) | Neutral label + state | `metadataOnlyCrewRow` for old rows |
| Computer Y² | `ySquaredPort` -> edge, crew in server tables | Local store + local crew | Largest consumer rewrite |
| Y² settled facts | `threadExtras` scans `agent_session_item` (`item_count`, `last_user_at`, `may_have_changed`, PR url) | Computed on the computer and sent as numbers/enums, or computed by the computer Y² locally | Cloud Y² never needed more than state |
| Memory (recall, save hook, dreams) | `memory` port, `runMemorySave`, `chatTitles` | v1: refuse for device chats; local memory folder; index-only read | Behaviour change: cloud and local chats stop sharing memory writes |
| Search | none in server code | Local FTS later | Decide on encryption first |
| Forks ("edit from here") | `conversationPoint`, `transcriptBefore`, R2 point messages, `forkPlacement` keeps device place | Local `point` table: copy messages `0..n`, new chat id, same computer; worktree and branch at first turn from the point's commit **[V placement logic `forkPlacement`]** | Fork of a device chat is created on the computer and registered as metadata |
| Side chats / helpers / subagents | `subagent` port opens and records children in Postgres; child rows carry `task_prompt`, `task_summary`; `afterDeviceTurnSettled` files the report | Children are local chats (same store); server gets child metadata rows only; report delivery local | Biggest server-logic move after Y² |
| Canvases | Items `kind:'canvas'`; `savedCanvasRevision` reads rows | Local items; `canvas.read` live op | Large html inline; keep as items or blobs |
| File changes / diffs | `fileChange` items from `localTurnCommit`; PR evidence | Items stay local; PR creation is the user's push | Nothing sent unless the user pushes |
| Files tab | Desktop only (`chat-files.ts`) | Add `files.*` live ops for web (worktree read) | New surface; consent covers it |
| Move to cloud / computer | Row flip / branch fetch | Upload / download of content (section 5) | Two-phase, identity preserved |
| Imports (continue a terminal session in cloud) | `local-import.ts`, `handoff-history.ts`: explicit upload of other agents' sessions | Unchanged (a deliberate user upload, cloud chat) | Not a local chat |
| Usage windows and limits | `recordTurnUsage`, `reserve`, `usage-meter` numbers | Unchanged; counts only | Whether local turns count against allowances is unverified today **[V known-limitations]** |
| Support and debug | Server logs name ids and status only **[V]** | Opt-in diagnostics bundle (below) | Today's "Copy diagnostics" has no per-chat data |
| Analytics and replay | `turn_started`/`turn_finished` with `place`; replay off while a local chat is open **[V]** | Unchanged; event allow-list kept | Page views still carry paths **[V]** |
| Training | `training-consent.ts` excludes device chats and any chat that ever ran a turn there **[V]** | Unchanged; nothing to train from anyway | Move to cloud keeps the exclusion |
| Account deletion | `account-deletion.ts` removes server rows and objects | Also: server cannot wipe computers; tombstones for chats; the app wipes the account's store on sign-out choice or deauth | New: "Delete my account" must say local data stays until the app removes it |
| Chat delete | `deleteAgentSessionForOwner` | Delete record + tombstone to the computer; computer deletes rows and blobs on connect | Tombstone TTL 90 days |
| Crash recovery / replay | `REQUEUE_STALE_BOX_TURNS_SQL`, conversation delivery by `items_rev` | Local `owner_epoch` recovery | Section 3.4 |

**Opt-in diagnostics bundle.** A support case about a failed turn cannot read
the chat. Add "Export a debug report for this chat" in the app: a zip made on
the computer with the turn timeline (step kinds, tool names, durations, token
counts, model id, error classes, retry counts, app/OS versions, server
request ids), content fields replaced by length and hash by default. A
preview lists exactly what is included; a second switch includes message text
for this one report. The user sends the file (email or an upload form with
30-day expiry). No automatic upload. Existing "Copy diagnostics"
(`packages/desktop/src/diagnostics.ts`, no content **[V]**) stays.

---

## 5. Move to cloud and Move to computer

**Move to cloud** (from the app on the computer the chat runs on; the button
already exists only there **[V local-execution.md]**):

1. Refuse while a turn runs. Lock the chat locally (`state='moving'`).
2. Workspace half (the move-to-cloud design's CLI half): push the chat's
   branch with the user's git (`pushChatBranch` in
   `src/server/jobs/device-workspace.ts` **[V]**). **Non-git folders**: the
   chat already has a repository, created by `setUpGit` (`git init` and a
   first commit) on first send **[V]**, but it has no remote, so there is
   nothing to push to. Upload a `git bundle` of the chat's branch to private
   storage and let the cloud VM clone from it. Limit: checkpoint storage caps
   an object at 48 MB (`MAX_BYTES` **[V]**); a larger repository needs a
   chunked upload or a refusal with a clear message **[?]**.
3. Content half: stream `item`, `message`, `point`, `blob` rows to a new
   ingest endpoint authenticated with the device identity (the chunk size is
   a 256 KB frame, resumable by `(chat, position)`). The server stages them in
   `chat_import_staging` and verifies counts and a rolling hash.
4. Commit in one transaction on the server: write `agent_session_item` rows
   with `agent_session_append_items` **[V]**, seed `api_turn` history (like
   `turn-history-seed.ts`), record the points, set `content_home='account'`,
   `execution_place='cloud'`, restore the real title and branch fields. The
   **same chat id** is kept, so links, the thread number and the Y² crew
   entry stay valid.
5. Secrets and repo setup follow the move-to-cloud design (project secrets
   already live on the server; the environment build is the cloud's).
6. The computer keeps a read-only "moved to cloud" marker and, by default,
   deletes the local content after the server confirms (a keep-a-copy
   switch exists). Training stays excluded (`ever ran a turn there` **[V]**).

**Move to computer** (cloud chat -> device) is the mirror: today it keeps the
server transcript **[V]**; under local-first it must **pull and purge**:
download items, messages, points, blobs; verify counts and hash; flip
`content_home='device'`; then delete `agent_session_item` rows,
`api_turn(_message)`, conversation points and objects, attachments and context
archives, `project_trace`, crew rows. The purge is the same routine as the
migration cleanup (section 6). A failed pull leaves the chat in the cloud.

Everything is **two-phase with a verify step**; at no moment is the only copy
in flight.

---

## 6. Migration of existing local chats

**What is there.** The feature is per-account gated by `YTIMESY_LOCAL_DEVICES`
**[V]**; no desktop release or tag exists yet **[V known-limitations]** and
the production state of device chats is "unknown to this document"
**[V desktop-launch-checklist.md]**. Device chats therefore exist mainly in
the **development** database from the owner's and testers' runs. I did **not**
query either database (no access from this task, and the repository rule
forbids listing real users). Inventory query for the owner to run read-only:

```sql
select s.id, s.device_id, s.created_at,
       (select count(*) from agent_session_item i where i.session_id = s.id) as items,
       (select count(*) from api_turn t where t.session_id = s.id) as turns
from agent_session s where s.execution_place = 'device' or exists
  (select 1 from api_turn d where d.session_id = s.id and d.executor = 'device');
```

(include chats that *ever* ran on a device; those moved to cloud are cloud
chats now and are not migrated.) Expectation **[I]**: tens to low hundreds of
chats, one or two computers, i.e. cheap to migrate **before launch**, which is
the strongest argument to do it now.

**Options**

| Option | What happens | Pros | Cons |
|---|---|---|---|
| A. Leave and label | Chat keeps `content_home='account'`; the UI shows "Stored in your account" and offers B | Zero risk, ships immediately | The privacy claim applies to new chats only; two kinds of local chat |
| B. Bring to this computer, delete from server (per chat or "all chats on this computer") | Two-phase pull + purge, from the app on the owning computer | User-driven, verifiable, reversible until purge | Needs the user to act; a chat whose computer is gone cannot be brought |
| C. Automatic | On first launch of the new app, pull and purge every device chat that belongs to this computer | Claim becomes uniform | Surprising deletion from the server; a bug here loses data |

**Recommendation**: B first (banner and Settings button, per chat and bulk), C
after one release for chats the user has not touched, **after a local backup
exists and a verify pass succeeded**, and A as the permanent fallback for
chats whose computer is revoked or gone (they stay in the account, labelled).

**Deletion guarantees.** A purge deletes, in this order, after the local copy
is verified (item count, last position, rolling hash of `item` and `message`
text): (1) objects: attachments, point messages, context archives (by chat id
prefix, the prefix helpers in `checkpoints/storage.ts` **[V `checkpointObjectPrefix`]**);
(2) `api_turn_message` and `api_turn.messages`/`items`; (3) conversation
points; (4) `agent_session_item`, `agent_session.items`, `items_tail`;
(5) `project_trace` rows by `session_id`; crew rows for the thread (cloud crew
and the computer Y²'s crew); `agent_peer_inbox` rows; `agent_task_*` results;
(6) last, neutralize the record (title -> neutral label, `device_folder`,
branches, `briefing`, `task_*`) and set `content_home='device'`. It does **not**
reach: lines the memory save hook already wrote into the user's memory repo
(account memory; the user decides, section 10), PostHog events (counts only),
and database dumps (35 days **[V]**). The purge job logs ids and counts only
and is idempotent; a re-run after a crash finishes it.

**Backfill order.** (1) Inventory per computer; (2) back up the server rows
for those chats to a private, access-controlled location for 14 days
(rollback), then delete that copy; (3) bring-home, newest chat first, one chat
at a time, while the computer is online; (4) verify; (5) purge in the order
above; (6) neutralize; (7) after the last chat is migrated, enable the
`refuse_device_content` trigger globally (until then it only guards
`content_home='device'`).

---

## 7. Privacy and security analysis

**Threat model**

| Threat | Today | Under local-first | Mitigation |
|---|---|---|---|
| Stolen computer | N/A (content in account) | Content on the disk | OS disk encryption (warn if off); field encryption on by default (owner decision); remote revoke blocks live reads and the device identity at once (`revoked_at`); no remote wipe promised |
| Malware as the user | Reads local files; the account is separate | Reads the store (and the keychain) | Out of scope; file mode 0600; same exposure class as the user's code and keys |
| Stolen web session | Reads all content in the account | Reads live content **only while the computer is on** and can message its chats, unless the person chose to be asked first (accepted by the owner, 2026-12-31) | Per-computer `remote_reads`, the optional question before a new device, new chats behind their own setting, read log |
| Compromised ytimesy server / insider | Can read everything | Can read in-transit queue (sealed at rest, plaintext during sealing) and live relays in memory | Sealed queue; no content logging; later E2E from the browser (X25519) is a v2 item |
| Rogue renderer content / XSS in the app window | Page can call server fns | Page can call the **bridge**, which now exposes the store | Bridge allow-list per method, `fromApp` sender checks already used for the browser panel **[V `desktop-bridge-exposure.test.ts` per local-execution.md]**; no bridge method returns paths outside the store; rate limits |
| Browser extension / shared computer (web) | Cached pages in IndexedDB | Device-chat pages are never cached | `chat-cache` exclusion |
| Backups | Server dumps | Time Machine copies the store; server dumps keep deleted transit rows 35 days | Documented; optional exclude from backup flag |
| Crash and error reports | Server redacts home-folder paths only **[V]** | Must not carry content | Device error text never sent; send class and code; extend `redactErrorText` or send none for device turns |
| Another user of the computer | | Separate OS accounts have separate `<userData>`; one DB per ytimesy account | 0600 and per-account directory |
| Training | Excluded **[V]** | Nothing on the server to train on | Unchanged |

**What "private" now means** (one paragraph for the product): *A local chat's
content is stored on your computer. ytimesy keeps a content-free record of it,
passes your messages through a short queue when you send from another device,
and relays live reads from your computer to your other devices without storing
them. Your model provider sees the prompts you send it. We never use local
chats for training or analytics content.* It does **not** mean ytimesy cannot
see live traffic in memory, or that a copy never existed in a backup.

---

## 8. Failure modes and recovery

| Failure | Behaviour |
|---|---|
| Computer offline or app closed | Web shows metadata, sends queue (7 days); nothing is lost; the chat resumes when the app starts |
| Disk full | A write fails with `SQLITE_FULL`: the turn pauses in state `waiting` ("Disk full"), already-committed rows are intact (WAL), the app refuses new turns below 200 MB free, Settings offers "Free up space" and export |
| Store corruption | `PRAGMA quick_check` at start (deferred after the window shows), full `integrity_check` weekly; on failure: stop writing, restore the newest verified daily snapshot, replay `outbox`, tell the user which chats are older than the snapshot; per-chat export remains. The server record is a pointer: a chat whose local row is missing shows **"content not on this computer"**, never silently disappears (the vanished-thread lesson) |
| App uninstalled | Windows installer prompts to export; macOS cannot intercept (section 3.2); data stays until deleted; the server record shows "content not on any device" and offers removal |
| Two windows | One process, one writer (single-instance lock **[V]**); the second launch focuses the first |
| Laptop sleeps mid-turn | Model stream breaks; on wake the runner resumes (section 3.4); server shows `offline` after 45 s |
| Clock changes | Ordering by `position` and `rev`, never by wall time; server stamps `last_active_at` on receipt; lease and TTL use server time only; local times are display only |
| Crash during a write | WAL replay; step-level transactions; unfinished tool calls become "interrupted" results, not replays |
| Server outage | Local chats keep running; the outbox holds state and usage events; limits are enforced when it flushes (a window of unmetered use exists, same as an offline period today [I]) |
| Computer renamed or removed | Neutral label refreshes; removed computer: chats show "content not on any device", transit rows and tombstones deleted |
| Update with a schema change | Backup copy, forward-only migration in a transaction; an older app refuses a newer `user_version` with a clear message |
| Account switch on one computer | Separate store per account id |

---

## 9. Phased delivery

Each phase ships and tests on its own; flags per account
(`YTIMESY_LOCAL_FIRST` user list, like `YTIMESY_LOCAL_DEVICES`).

| # | Phase | Ships | Tests |
|---|---|---|---|
| 0 | Spike (done, [local-first-spike.md](local-first-spike.md)) | `node:sqlite` in the packaged Electron (macOS only run), `kill -9` durability, DeviceHub hibernation cost, sealed box in Workers, bridge latency | Throwaway; all go or go-with-change; Windows, Linux, power loss and a real Cloudflare account not run |
| 1 | **Local store + dual-write** (flag) **[BUILT, branch `local-first-phase1`; see the note below the table]** | Store package; `LocalTurnSession` writes locally **and** to the server as now; parity checker compares both per chat | Unit tests of schema and paging; fault injection: kill the process at every write boundary of a scripted turn (`device-turn-e2e.test.ts` harness, `HARNESS_DRIVE`), assert store equals what the server holds; corruption injection (truncate WAL) |
| 2 | **Read path from the store on the computer** **[BUILT, branch `local-first-phase2`; see the note below the table]** | Bridge `chats.*`; the desktop page reads device chats locally; local send path (pairs with `first-word`) | Harness: app with the fake edge **off**, chat still opens and sends; page and delta equality against server reads from phase 1; Playwright on the packaged app |
| 3 | **Metadata-only server + stop sending content** | `content_home`, neutral label, slim finalize, stale sweeps content-free, ports refused or localized, transit queue (sealed), crew and Y² local, capabilities without paths, `refuse_device_content` | **Canary test**: a unique string in the prompt, in a file the agent reads, in a tool result, in an attachment and in a screenshot name, run through a full device turn (including a helper, a fork and a Y² wake) on PGlite and a fake object store, then scan **every table, every storage prefix, every log line and every analytics payload** for the canary; also lease-recovery fault injection (kill runner mid-turn, server restarts, 45 s sweep) |
| 4 | **Live fetch for web/phone** | DeviceHub, protocol, consent and approval, offline states, chat-cache exclusion | Protocol tests with a fake device; backpressure and slow-viewer tests; auth tests (wrong user, wrong chat, expired envelope, replay); screenshot checks for the offline card and the no-snap title swap |
| 5 | **Migration and moves** | Bring-home and purge, Move to cloud upload, Move to computer pull, non-git bundle | Two-phase fault injection (kill between pull and purge, between upload and flip); purge idempotence; canary scan after migration; rollback restore |
| 6 | Optional account sync | See section 10 | Convergence and conflict tests |

**Phase 1 built (2026-12-02).** Code in `packages/desktop/src/local/store-chats/`; how it works and what is checked: [local-execution.md](../local-execution.md), "Local store (phase 1)". Built: the store (`node:sqlite`, WAL, field-level AES-256-GCM, migrations, quick check at open, daily backups), the key ring with the unskippable recovery key and the import path, async `safeStorage` in `host.ts`, `LocalTurnSession` (dual write, local commit before the relay event, failures never fail a turn), the persisted tool journal, orphan recovery, the parity checker with a developer command and Help > Diagnostics > Local store check, and the `kill -9` harness as tests. Remaining from this phase's list: a SQLCipher swap is not built (the interface is narrow for it); attachments and canvases have tables and calls but nothing writes them yet (phase 2); the `receipt` dedupe table and the `outbox` belong to the transit queue (phase 3); `chat` has no title, folder, branch or settings columns yet (phase 2); search over content is not built (an in-memory index, phase 2 or later); the recovery key's "type it back" proof is a read-back from the saved file or the cleared clipboard because native dialogs have no text field. Not proven: Windows and Linux, power loss, the signed build's Keychain behaviour.

**Phase 4 built (2026-12-02, branch `local-first-phase4`).** How it works: [local-execution.md](../local-execution.md), "Standing connection and live reads (phase 4)". Built: the DeviceHub Durable Object (hibernatable, one socket per computer, replace-old, auto-response ping, presence written on change or every 5 minutes, revocation at connect and at each presence write, an immediate close when a computer is removed), the frame protocol of the spike (256 KB frames, 4-frame credit, explicit end and error lines, a hold for the approval dialog), the device client (liveness watchdog, jittered backoff, HTTP heartbeat and claim as fallback), the push replacing the held wait (removed), the signed read envelope re-checked on the computer, the eight ops answered from the phase-1 store, `remote_reads` plus the first-read dialog and local read log, the web live-read and sealed-send endpoints, the offline-computer sidebar filter and fail-closed message (behind `YTIMESY_LOCAL_FIRST`), the sealed transit queue (migration written, not applied) with key publication and rotation. Remaining: the desktop settings controls (remote reads, approvals, read log, key rotation) and the inbox `store` hook belong to phase 2; the browser UI that calls the endpoints (lazy) and the no-snap title swap; the Node origin does not serve the hub (Worker only); the edge public key is fetched over TLS on first use rather than delivered at pairing; per-user read limits are per isolate; a Windows and Linux run; a real Cloudflare account (hibernation billing, close behaviour); a real Electron proof against the benchmark stack was not run.

**Capacity (measured on `wrangler dev --local` with a counting database stand-in; constants for the old design).** Database queries per connected computer in steady state: 0 (60 computers, 20 s of 1 ping per second, repeated unchanged presence and pushes: 0 extra queries; connect is 2 queries: the revocation check and the presence write). Presence at 5 minutes is 0.2 writes per computer per minute, 3.3 per second at 1,000 computers. The old design at 1,000 computers: heartbeat plus claim poll about 717 queries per second (20 s register, 3 s poll of 2 reads), plus the held wait about 33 more per second per held second of look (1,050 per second in the spike's accounting). Limits: 30 connects per computer per 10 minutes (429), 8 concurrent and 120 per minute reads per computer, 240 reads a minute per user per isolate, 4 MB per response, 1 MiB per frame accepted, 256 KB sealed message, 50 waiting messages per computer, one socket per computer so a user's sockets are bounded by the 20 computers an account may pair.
**Phases 2 and 4 integrated (branch `local-first-integrate`).** Phase 4 owns the claim, heartbeat and connection code (the held wait stays removed); phase 2 adds only `startLocal`, `/box/v1/device/start`, the chats bridge and the page seam. A computer's own send creates its turn already running, so the hub's push is not involved. The phase 4 inbox `store` hook is wired to the store on branch `desktop-try-inbox` (2026-12-03: store migration 3, `store-chats/inbox.ts`; a stored message is not yet turned into a started turn) and proven in the hidden app against the real hub (docs/local-execution.md, "Phase 4 real-app proof").

**Phase 3 built, partly (2026-12-03, branch `worktree-agent-af40f7405900d0834`).** See [local-execution.md](../local-execution.md), "Metadata-only server for local chats". Built: a), b), c), d), e) for chats created or opened under the flag, with the migration written and not applied. Not built: the sealed transit queue turning a stored message into a started turn (sends from the web to such a chat are refused), helpers and Y2 chats as content-free chats, capabilities without folder names and paths, the `local_chat_inbox`-style tombstones.

**Phase 2 built (2026-12-02).** How it works and what is checked: [local-execution.md](../local-execution.md), "Local store (phase 2)". Built: `ytimesyDesktop.chats` (list, page, since, detail, blob, rememberView, send) behind the flag; page and delta reads over the store with the server's page rules and the page diet in TypeScript (checked against the SQL on PGlite); one data-source seam under the page's session reads (design risk 1 turned out to be a switch, not a rewrite, because the delta reader and the page already read through one function) with server fallback for a chat that is missing, incomplete or began before the store; local titles in the sidebar; the local send path with optimistic server registration (`/box/v1/device/start`, exactly once by the shared turn id, grant gate, refusal cancels and rolls back); the computer's completion stamp. Remaining: the server still holds every chat's content and writes titles (phase 3); a chat that began before the store is read from the server; a turn run while the store was off is not detected as a gap; sends with attachments, behind a running turn, with memory on or fresh secrets are not on the fast path; no persistent outbox when the server is unreachable (the local turn is cancelled after 30 s); the desktop Y2 side (phase 3); no offline reading with no network at all (the shell still loads from the web origin). Not proven: Windows and Linux, a signed build, real Postgres for the `enqueueApiTurn` change.

Sizing is by order and risk, not by human time: phase 3 is the audit-heavy one (every server reader and writer in section 2.3), phase 2 depends on how the page's data layer is structured, and phase 4 depends on the spike. Each phase is an independent run of agents with its own tests.

**Riskiest assumptions** (each has a cheap early check):

1. The desktop page's data layer can switch to a local source for device chats
   without a rewrite. Check: list the page's server function calls for a chat
   (`agent-session.fn.ts` and the chat route) in phase 0 and prototype
   `chats.page` behind the existing view model.
2. `node:sqlite` is available, stable and fast in the packaged Electron on all
   three OS. Check: spike confirmed macOS arm64 only; Windows and Linux remain.
3. A hibernating DO socket per computer is affordable and reliable at
   power-user scale. Spike: affordable by the docs' model and works under local
   emulation; production hibernation billing and close behaviour unverified.
4. No other server path stores a device chat's content. Check: the canary test
   in phase 3 is the only credible proof; reading code is not enough.
5. Crash recovery from a single local copy is as good as the server's current
   takeover. Check: fault injection across every write boundary.
6. Users accept "web shows metadata only when the computer is off".

---

## 10. Open decisions for the user

| # | Decision | Recommendation | Cost of the alternative |
|---|---|---|---|
| 1 | Encryption at rest default | **DECIDED by the owner: ON by default in v1** (field-level encryption with a data key wrapped by `safeStorage`, plus a recovery key the person can save, so a reset keychain does not make history unreadable) | Loses SQL search over text (in-memory index; spike measured it); the safeStorage sync API is deprecated in Electron 45 (use async); a lost keychain without the recovery key makes history unreadable (the vanished-thread failure) |
| 2 | Account sync in v1 | **Defer.** Build the store with stable ids and revs so a later "Back up this chat to my account" is one more export path | In v1: a second source of truth again (the Codex lesson), conflict handling, and a weaker claim; 10-15 days plus ongoing bugs. If wanted later, do it as per-chat opt-in snapshots first, not live sync |
| 3 | What web shows when the computer is off | Metadata only, with the neutral label; sends queue for 7 days | Showing a last-seen snapshot would put content on the server; refusing sends loses today's behaviour |
| 4 | Existing local chats | **B then C** (bring home, then automatic for untouched chats), A for orphans; do it before launch | A only: two classes of local chat forever; C immediately: risk of a purge bug with no user in the loop |
| 5 | Diagnostics policy | **Opt-in, local, redacted-by-default debug report**, manual send; no automatic upload; content included only after a preview and a second switch | Automatic upload: faster support, breaks claim 1; none: slow debugging of "my turn failed" |
| 6 | Retention | **Keep until the user deletes**, visible size, "Free up space" | Auto-delete after N days: surprise loss; unlimited growth is the cost of the default (GB-scale at 500 chats) |
| 7 | Reads from other devices | Per-computer setting **on by default for new pairings**, plus read log; the question before a new device is a choice, off by default (changed 2026-12-31) | Off by default: safest, but the web/phone story needs a setup step; no approval: stolen cookie reads content |
| 8 | Memory for local chats | **v1: no account-memory writes or query-bearing reads**; the account memory index is pulled to the computer and recalled locally; saves go to a computer-local folder | Allowing the `memory` port keeps continuity but sends the current prompt to the edge and the save hook sends text to a cloud model (verified present, section 2.1) |
| 9 | Folder names and repo names in capabilities | **Opaque folder ids**; repo `owner/name` kept only because Move to computer needs it | Keeping names and paths contradicts the neutral-record decision; dropping the repo name loses automatic Move to computer matching |
| 10 | Transit TTL | 7 days | Shorter (24 h): less content at rest, more lost "sent while off" messages; longer: more time at rest |
| 11 | Sealed queue vs plain | **Sealed to the computer's key** (`local_device.public_key`) | Plain: no key management, content at rest in the queue |
| 12 | Cloud Y² title text | Neutral label | Real title would break the decision |
| 13 | Offline reading in the desktop with no network | **Not in v1** (the shell loads from the web origin); decide whether to cache the shell | Caching the shell works in Electron (spike: service-worker shell loads offline), but the app is SSR with server functions, so offline reading needs the bridge-backed data layer first; it also changes the update model |

---

## 11. Impact on first-word latency, benchmarks, memory and cold start

**First word.** Positive and compatible. The local send path removes the server
write before the first token; `history()` becomes a local read; the lease can
register in parallel (section 3.4). The risk is the opposite: if the fast path
lands first with server persistence, phase 2 must replace that write; keeping
one `startLocalTurn` entry point avoids rework. The standing device socket is
the shared piece (push, cancel, live reads): agree on one socket and one hub
before either side builds it.

**Hello tokens and benchmarks.** Unchanged: the store does not alter the
prompt, tool list or model requests. The Terminal-Bench and other benchmark
runs use the bridge and cloud paths, not device chats **[V per
local-execution.md and the benchmark docs]**. The `memory` change (decision 8)
affects only device chats, which benchmarks do not use. The packaged-desktop
baseline scripts (commit `d54c754f`, ADEMark-style) should gain three rows
after phase 2: cold start to window, resident memory after opening a 5,000-item
chat, and store size per 1,000 items.

**Memory and disk cost.** SQLite in the runner worker is small (tens of MB
resident with a large page cache cap; set `cache_size` low). Disk: section 3.2
estimates (1-5 MB per ordinary chat, GB-scale for a heavy user). The renderer
holds fewer items than today only if pages come from the store with the same
page sizes (256 KB) **[V constants]**; the existing renderer out-of-memory
handling (`crash-recovery.ts`) stays relevant.

**Cold start.** Open the database and read the chat list (a few ms; **[spike: node:sqlite adds 2.1 ms median to a packaged cold start]**). Run
`quick_check` after the window is visible (it is O(database size), hundreds of
ms to seconds for a GB-scale file **[I]**). The runner no longer needs a
server round trip to start a local send.

---

## Appendix: the five hardest problems

1. **The desktop UI has no local data path.** It is the remote web app with a
   server-function data layer; making it read device chats from a bridge, and
   not rendering at all without the network, is bigger than the store itself.
2. **Every server path that touches a transcript must stop or move**, and
   there are many quiet ones (sweep-written error items, titles, crew notes,
   `project_trace`, memory, context archives, conversation points, helper
   events, Y² facts, sidebar sentinels). Only a canary scan proves it.
3. **A standing, authenticated, back-pressured channel to each computer** that
   does not exist today, shared with the `first-word` push work, with an
   affordable idle cost.
4. **Crash and lease recovery with a single local copy**, including a
   persistent tool journal, orphan detection, and content-free server sweeps.
5. **Two-phase moves and migration with identity preserved**, including
   non-git folders (no remote to push to, 48 MB storage object cap) and a
   purge that must never run before verification.
