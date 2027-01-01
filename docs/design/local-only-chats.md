# Local-only chats

Status: design, 2026-12-07. Base: branch `desktop-try` (`d3f2b87d`). No code,
no migration, nothing pushed. Read with
[local-first-chats.md](local-first-chats.md) (the earlier design),
[local-first-spike.md](local-first-spike.md) and
[../local-execution.md](../local-execution.md).

Marks: **[V]** verified by reading the code named next to it. **[I]** inferred
or proposed, not run. **[?]** unknown; needs a spike or an owner answer.

## 1. The decision

The owner's decision (2026-12-07):

- A chat or project that runs on a person's computer has **no record in our
  database**. Not a content-free record, not a neutral label, not an opaque
  folder id.
- The computer's app store holds all of its state. The web app and the
  person's other devices are clients: they read it **live through the
  DeviceHub relay while the computer is online**.
- The server keeps only the account, which computers are paired, and what the
  product needs to run cloud things (cloud chats, repository projects,
  secrets, model connections, usage for cloud work).
- Imported coding-agent sessions become the same kind of thing as every other
  chat made in the app: one local store, one list, one open path, no
  adopt or handoff special case.
- Cloud chats and projects stay as they are. **Move to cloud creates the cloud
  record at the moment of the move.**

What this changes in the earlier design. `local-first-chats.md` kept a small
metadata record per local chat on the server (section 3.3: `agent_session`
with `content_home='device'`, a neutral label, state, timing) and a transit
queue for sends from other devices (section 3.6). Both go away. Its local
store (3.2), live reads (3.5), sealed messages, read approvals, recovery key
and the rule that local turns are not metered stay. Sections 3.3, 3.6, 5 and
6 of that document are superseded by this one; its phases 1 to 4 are what is
built today.

Why the record is not needed: the web app lists chats from the database today
only because it was built as a cloud product **[V]** (`agent-sessions.ts`
list query, `local-chat-visibility.ts`). Nothing in a chat's life on a
computer requires a server row once the computer can answer "list your
chats" over the relay it already holds open.

## 2. Where the server touches a local chat today

Each row: what it is, where, and the verdict. **Needed**: stays in some form.
**Replaceable**: the job stays, the server part goes (the computer or the
relay does it). **Droppable**: no longer has a job.

### 2.1 Chat and turn records

| Touchpoint | Where | Verdict |
|---|---|---|
| `agent_session` row with `execution_place='device'`, `content_home='device'`, neutral title `Chat on <computer>`, `device_id`, `device_folder` (opaque), `project_id`, `turn_status`, `thread_number`, `listed_model_id` | `registerContentFreeTurn` (`adapters/content-free-turns.ts:92`), migration `20261203030000_content_home.sql` **[V]** | **Droppable.** The id, title, state, project and model all live in the store (`chat`, `title`, `meta`, `turn` tables, `store.ts`) **[V]**. |
| `api_turn` row per turn (`executor='device'`, `device_id`, lease, heartbeat, `run_attempts`, `content_home`) with `messages` and `items` forced to `'[]'` | `BOX_CLAIM_COLUMNS`, `api-turns.ts:959-974`; `touchContentFreeTurn`, `finalizeContentFreeTurn` called from `turn-box-edge.ts:281-303` **[V]** | **Droppable** for local-only turns. The lease and heartbeat exist to stop two runners owning one cloud turn; a computer owns its own turns. The store's `turn.owner_epoch` already marks orphans after a crash **[V]** (`store.ts`, `local-turn-session.ts`). |
| Device claim queue: a queued `api_turn` that a computer claims over `device/claim` or after a hub `wake` | `TURN_BOX_PATHS.deviceClaim`, `DeviceEdgeClient.claim` (`turn-box-client.ts:677`), `device-inbox-turns.ts` **[V]** | **Replaceable.** Starts arrive as a relay frame to the online computer (section 4.3). Nothing is queued. |
| The no-content triggers `agent_session_no_device_content`, `api_turn_no_device_content`, `*_item_`, `*_receipt_`, `*_inbox_`, `*_message_no_device_content_*` | `20261203030000_content_home.sql` **[V]** | **Droppable.** They defend a record that no longer exists. |
| `agent_session.content_home` and `api_turn.content_home` columns, read on every turn | `api-turns.ts:130, 437, 452, 485` **[V]** | **Droppable** after the code that reads them is gone. |

### 2.2 Registration, grants and the turn protocol

A local turn today is a box turn against the edge. The computer chooses the
turn id and lease, starts the turn at once, and registers the same send with
the server; every later call waits for the per-turn grant **[V]**
(`local-send.ts` header, `LOCAL_START_GRANT_WAIT_MS = 30_000`).

| Touchpoint | Where | Verdict |
|---|---|---|
| `deviceStart` registration and the grant | `TURN_BOX_PATHS.deviceStart`; `device-send-start-live.ts` (`sendComposerMessage`, `registerContentFreeTurn`); `local-send.ts` (`startLocalSend`, outbox, `resumeOutbox`) **[V]** | **Droppable.** A local-only turn has no server identity, so there is no grant to wait for and no refusal to roll back. The 30 s grant wait and the outbox go with it. |
| Lease calls: `renew`, `checkpoint`, `progress`, `finalize`, `history`, `cancel` | `TURN_BOX_PATHS`; `turn-box-edge.ts` ops (`renewApiTurn`, `touchContentFreeTurn`, `finalizeContentFreeTurn`) **[V]** | **Replaceable** by a standalone turn session that writes the store only (section 4.2). `LocalTurnSession` already writes the store beside the server calls **[V]** (`local-turn-session.ts`). |
| `reserve` (token reservation) and usage rollup | `reserveApiTokens` (`turn-box-edge.ts`); `usage-rollup.ts:46` skips `executor='device'` **[V]** | **Droppable.** Local turns are not metered (owner decision, 2026-12-02) and the rollup already skips them. |
| Ports a device turn calls: `deviceProjectSecrets`, `deviceSaveSecret`, `deviceAdopted`, `deviceCommitAuthor`, `deviceModels`, `deviceRefusedPush`, `deviceMarkPushRequested`, and the four `deviceMove*` ports | `DEVICE_ONLY_PORTS`, `turn-box-edge.ts:99-120` **[V]** | Mixed. Secrets, commit author and models: **replaceable** by local sources (keychain, git config or the cached sign-in identity, `codexPlanModels` in `device-codex.ts`). Push guard: **replaceable** (the guard file already exists, `local-git-guard.ts`). `deviceMove*`: **needed** only at Move to cloud (section 4.6). |
| Helper chats (subagents) | The header of `device-turn-ports.ts` says the edge opens and starts them; but for a chat whose content stays on its computer the agent tools are **not offered at all** (`contentStaysHere`, `api-turn.ts:1356-1366`) **[V]**. `local-helper-forks.ts` covers the git side only. | **Off today for these chats, so not a regression.** Bringing helpers back to local chats needs helper chats in the store, started by the computer. See section 9, question 1. |
| `authorizeModel`, model proxy | `turn-box-edge.ts` | **Not used** by local routes: they use the person's own login and keys on the computer **[V]** (`device-turn-ports.ts` header). |

### 2.3 Projects and Y²

| Touchpoint | Where | Verdict |
|---|---|---|
| Folder project: `project.kind='folder'`, `local_folder_id`, `name` and `full_name` set to the folder's **display name** in the clear | `saveFolderProject` (`adapters/projects.ts`), `addFolderProjectFn` (`features/projects/folder-project.fn.ts`), migration `20261205000000_local_folder_project.sql` **[V]** | **Droppable.** A folder group is a local concept (section 4.1). Note: the folder name is stored in plain text today, which the earlier design's "opaque ids" wording did not cover. |
| Computer Y²: one `agent_session` per project per computer with `chat_role='y2'`, unique index `agent_session_one_computer_y2` | `ensureComputerYSquaredChat` (`adapters/y-mode.ts`), `projectYSquaredSet` (`services/y-squared-places.ts`), migration `20261202120000_y_squared_per_computer.sql` **[V]** | **Replaceable.** The computer's Y² becomes a role chat in the store. It already reads threads from the store (`storeThreadSource`, `store-chats/y-squared-source.ts`) **[V]**. |
| Cloud Y² sees local threads as neutral rows (crew notes) | `noteChat`, `projectComputers` (`local-devices.ts:707`) **[V]** | **Droppable.** The cloud Y² covers cloud threads only (section 5, row 5). |
| Repository projects (GitHub) | `project` table | **Needed.** They are cloud records. A local chat may belong to one by id (section 4.1). |

### 2.4 Devices, capabilities, sends, stops

| Touchpoint | Where | Verdict |
|---|---|---|
| `local_device` row: name, platform, version, last seen, `running`, `public_key`, `remote_reads`, `remote_starts`, `hub_connected`, `revoked_at` | `local-devices.ts` (`createLocalDevice`, `touchLocalDevice`, `deviceForLiveRead`) **[V]** | **Needed.** Pairing and presence are account data. |
| `local_device.capabilities` holds `folders[]` with **name, absolute path** and `repo` (`owner/name`), re-sent on every heartbeat and hub hello | `capabilitiesFromState` (`domain/local-capabilities.ts:71-107`), `host.ts:538`, `touchLocalDevice` writes it **[V]** | **Droppable, and a privacy finding.** Real folder paths are on the server today for every allowed folder. The target reports models and providers only. |
| Sends from another device: `sendToLocalChat` seals to the computer's key and stores a `local_chat_inbox` row (TTL 10 min, `INBOX_TTL_MS`) | `services/local-live-read.ts`, `adapters/local-chat-inbox.ts`, migration `20261203020000_local_first_hub.sql` **[V]** | **Replaceable.** A send is a sealed frame over the live relay to an online computer. An offline computer refuses it. No row. |
| Remote starts setting and `placeNewChatOnDevice` / `assertLocalPlaceAllowed` (a web "start a chat here") | `local-devices.ts:138, 357` **[V]** | **Replaceable** by a `chat.place` request over the relay (section 4.3). The setting stays, on the computer. |
| Stop from another device: `cancelApiTurn` sets `api_turn.cancel_requested`; the computer learns it from `renew` or a hub push | `api-turns.ts:1610`, `executor.ts:1667` **[V]** | **Replaceable** by a `stop` request over the relay. |
| Chat creation rate limit | `takeNewChatSlot` (`chat-creation-rate.ts`, called in `agent-sessions.ts:41`) **[V]** | **Droppable** for local chats. It guards cloud resources a local chat never uses. |
| Analytics events `turn_started` / `turn_finished` with `place:"device"` | `services/turn-analytics.ts` **[V]** | **Replaceable.** The app sends its own content-free counts under the person's analytics choice. |

### 2.5 Move, lists, reads

| Touchpoint | Where | Verdict |
|---|---|---|
| Move to cloud: `deviceMoveState`, `deviceMoveHistory`, `deviceMoveCommit`, `deviceMoveAbort`; `restoreDeviceChatItems`, `abortDeviceChatMove`, `placeChatInCloudFromOwnTurn` flip `content_home` in one transaction | `device-move-to-cloud.ts`, `adapters/device-move.ts` **[V]** | **Needed, simpler.** The move becomes "create the cloud chat and upload its history". Failure leaves the chat local and nothing on the server. The flip, the abort and the trigger exemption go. |
| Move to computer: `moveChatToDevice` reads a cloud chat and places it on a computer; `device_adopt_branch` | `local-devices.ts:573`, migration `20261201090000_chat_device_adopt_branch.sql` **[V]** | **Needed, reversed.** The app reads the cloud chat as its owner, writes a local chat, then the server deletes the cloud chat. |
| Web sidebar list: server list of `agent_session` rows; chats of an offline computer are filtered out with `CHAT_VISIBLE_WHILE_COMPUTER_ONLINE_SQL` | `agent-sessions.ts:407`, `local-chat-visibility.ts` **[V]** | **Replaceable** by a `list` request to each online computer. |
| Desktop sidebar: server list first, then this computer's entries merged in only where the server list cannot be read (`withLocalChats`), and local titles over neutral server titles (`withLocalChatTitles`); imported rows added separately (`ImportedSessionsFeed`, `importedThreadRows`) | `domain/local-chat-reads.ts`, `workspace-home.tsx`, `workspace/imported-sessions-section.tsx` **[V]** | **Replaceable.** The app lists the store, then adds cloud chats from the server. |
| Web open: `placement` lookup (`chatPlacement`) to find the chat's computer, then `liveRead` ops `page`, `since`, `subscribe`, `detail`, `blob`, `canvas`, `files`, `titles` | `services/local-live-read.ts`, `domain/device-hub-protocol.ts` (`READ_OPS`) **[V]** | **Needed, re-addressed.** The reads stay; the lookup of "which computer holds this chat" comes from the computer list the web already holds, not from a chat row. |
| Hub pushes: `wake` (`turn`, `inbox`, `settings`), `changed` (chat id and a counter, content-free), presence | `device-hub-protocol.ts`; `noteChat`, `device-hub-notify.ts` **[V]** | **Needed.** `changed` also tells open pages the list changed. `wake` for `turn` and `inbox` goes. |
| Hub liveness, caps, close codes, credit window, approval hold | `HUB_*` constants **[V]** | **Needed, unchanged.** |
| Read approval on first read from a new viewer; remote reads setting; read log | `store-chats/live-reads.ts`, `read-approvals.ts`, `deviceRemoteReads` **[V]** | **Needed, unchanged**, extended to the new ops. |
| `/box/v1/device/local-first` (is this user on the rollout) | `TURN_BOX_PATHS.deviceLocalFirst` **[V]** | **Needed** as the switch for this change (section 7.3). |

## 3. What the user sees

- On the computer: one list of chats and project groups, from the store. A
  chat made in the app and an imported session are the same row, the same
  open path and the same first message. Cloud chats and repository projects
  are added from the server.
- On the web or a phone: the cloud chats as today, plus a "Computers"
  section. Each online computer shows its chats and project groups, read live.
  An offline computer shows its name and "offline", and nothing of its chats.
  With no computer online, only cloud chats and one short line.

## 4. Target model

### 4.1 What lives where

**On the computer (the app's encrypted store, `store-chats/store.ts`)**

- Chats, turns, items, messages, canvases, blobs, the tool journal, search
  index: as today **[V]** (tables `chat`, `item`, `turn`, `message`,
  `tool_journal`, `canvas`, `blob`; sealed `title` and `meta`).
- **Where a chat belongs.** New in `meta`: a `home` that is either
  `{ kind: "repository", projectId }` (a cloud repository project, by id) or
  `{ kind: "folder", folder }` (a folder group). Today the page notes the
  project the server listed the chat under (`noteProject`, `store.ts`) **[V]**;
  the store becomes the owner of that fact.
- **Project groups.** A folder group is derived: the set of chats with the
  same folder, plus a small `group` table for per-group settings (Y² on or
  off, colour). It has no server twin.
- **Y² per computer.** A role chat (`role: "y2"`) per group, run by the
  existing local Y² source. It reads the store directly.
- Imported sessions: ordinary chats with `meta.importedFrom` and
  `meta.bulkImport` as provenance only (section 6).
- Settings that are about the computer: remote starts, remote reads, folder
  allow list, read log, push guard.

**On the server**

- Account, sign-in, consent, model connections, cloud chats and projects,
  secrets, usage for cloud work: unchanged.
- `local_device`: id, user, name, platform, version, last seen, `running`,
  `public_key`, `remote_reads`, `remote_starts`, `hub_connected`,
  `revoked_at`. `capabilities` shrinks to providers and model ids; **no
  folder name, path or repository** (**[I]** a scrub of the stored value is
  part of the cleanup).
- The relay state in the DeviceHub Durable Object (socket, presence,
  in-flight requests). Nothing persisted per chat.
- Content-free operational logs (counts, sizes, close codes), no chat ids
  beyond what a request needs while it is in flight.
- Crash and error reports: unchanged, with the existing path redaction.
  Tightening them is the privacy audit's job (section 9, question 10).

### 4.2 The turn

A send in the app's own window starts the turn on the computer and nothing
else. The turn session is a **standalone session** with the same surface as
`TurnBoxTurnSession`: history from the store, progress to the window's relay
events, checkpoint and finalize to the store, `reserve` a no-op, the device
ports answered locally (section 2.2). `LocalTurnSession` is the starting
point: it already mirrors the interface and writes the store **[V]**; the
change is that it stops forwarding to a server session.

A crash leaves the turn `interrupted` in the store at next launch and the
notice "Interrupted when ytimesy closed. Send a message to continue." is
unchanged **[V]** (`store.ts`, settle on launch). There is no server side to
settle, so `local-settle.ts` and `settleInterrupted` go.

### 4.3 Live reads and the list

Existing ops stay (`page`, `since`, `subscribe`, `detail`, `blob`, `canvas`,
`files`, `titles`). New ops, all computer-addressed:

| Op | Kind | Arguments | Answer |
|---|---|---|---|
| `list` | read | `cursor?`, `limit` (1 to 100), `query?` (title text) | One page of rows: `id`, `title`, `home`, `state`, `updatedAt`, `role`, `model`; plus the project groups and each group's Y² chat id |
| `chat.send` | write | `chatId` (new or existing), `messageId`, `sealed` (to the computer's key), `place?` (a folder choice from `list`) | `accepted`, or a refusal code |
| `chat.stop` | write | `chatId` | `stopped` or `idle` |
| `chat.place` | write | `home`, folder id from the computer's allowed list | `chatId` |

Rules that carry over from the spike **[V]** (`device-hub-protocol.ts`):
frames up to 256 KB, a 4-frame credit window, explicit `end` or `err`, a 4 MB
response cap, 8 concurrent reads and 120 per minute per computer, 240 per
minute per user at the web Worker. A `list` row is about 300 bytes, so a page
of 100 is about 30 KB. A `chat.send` carries at most 200 KB of plaintext
(`SEND_MAX_PLAINTEXT_BYTES`); attachments from the web are out of the first
cut (section 9, question 6).

`changed` frames gain a scope: a chat id as today, or the list. A page that
holds the list refetches on it.

### 4.4 Auth

- The browser holds a signed-in session. The web Worker checks the user,
  finds the user's online computers from `local_device` (`deviceForLiveRead`),
  and signs a short-lived envelope (`issueReadRequest`): user, device, op,
  `argsDigest`, viewer id and label **[V]** (`services/local-live-read.ts`).
  List and write ops use the same envelope with no `chatId`, or the chat id
  for chat ops.
- The computer verifies the edge's signature, that the envelope's user owns
  this device, the nonce (replay), the op and the argument digest, then the
  question before a new device, when the person turned that on (local-first-chats.md 3.5).
  Writes (`chat.send`, `chat.stop`, `chat.place`) need a separate **remote
  starts** permission, off by default for new chats, as today **[V]**.
- Only the signed-in owner can ask: there is no shared or public read.
- A sealed message is sealed to the device key (`sealToPublicKey`) with the
  device and chat as context, so the relay and the Durable Object carry
  ciphertext for sends **[V]** (`sealedContext`). Reads are plaintext frames
  in the relay's memory, as the earlier design states (no end-to-end
  encryption for live reads; the non-goals in its section 1 still hold).

### 4.5 Offline and no computer

- A computer that is off: the web shows its name with "offline", and none of
  its chats. This is already the rule for the sidebar **[V]**
  (`COMPUTER_OFF_MESSAGE`); it now follows from the design.
- A computer that is online with reads off: "Reading chats on this computer
  from other devices is turned off there." **[V]** (`PLAIN["reads-off"]`).
- No computer paired or none online: the web shows cloud chats and one line.

### 4.6 Move to cloud and Move to computer

- **Move to cloud:** the agent's `move_to_cloud` plan, approval and native
  confirmation stay **[V]**. The server steps change: the computer pushes the
  branch, then asks the server to **create** the cloud chat and uploads the
  history in chunks (`deviceMoveHistory` today), then the server commits. The
  chat then exists in the cloud and the local copy is marked `movedToCloud`
  (a snapshot) **[V]** (`ChatMeta.movedToCloud`). The rest of the turn that
  made the move follows when it ends (`finish`). Secrets go by name as
  today. There is no flip and no abort that needs a trigger exemption.
- **Move to computer:** the app reads the cloud chat as its owner, writes a
  local chat with the same content, and asks the server to delete the cloud
  chat. The chat then exists only on that computer.

## 5. What breaks or changes, and what we do about it

| Area | Change | Answer |
|---|---|---|
| Offline visibility | The web shows nothing of a computer that is off. Already true for the sidebar; now also true for the list's existence. | Accept. The "Computers" section says which computers are offline. |
| Losing the computer loses the chats | No server copy exists. A wiped or stolen laptop takes its local chats. | Say it in the privacy text. Offer a plain export (one file per chat, readable) and Move to cloud as the backup. Do not add a silent sync. The store's recovery key already covers a keychain loss, not a disk loss **[V]**. |
| Usage meters and limits | None for local turns: already not metered **[V]**. The new-chat rate limit no longer applies. | No change needed. |
| Notifications | No server push for a local chat. | The app raises its own OS notification on the computer. A web page that is open sees `changed` frames live. Email or push for local chats is not offered. **[?]** confirm no existing feature sends one. |
| Y² rows | The cloud Y² no longer lists local threads. A computer's Y² lives on that computer. | The cloud Y² covers cloud threads. The web shows each online computer's Y² read live. Say so in the Y² intro line. |
| Project filter | Built from two sources. | Union of the server's repository projects and the computer's folder groups; same entry per name (the rule just shipped). |
| Search | Server search covers cloud chats only. | Desktop keeps its local index (`search-index.ts`). From the web, `list(query)` searches titles of online computers. Content search is desktop only. |
| Move to cloud | Simpler, see 4.6. | The trigger-exemption and abort code are deleted. |
| Other devices | A chat belongs to one computer. Two computers hold two sets. | The web lists computers separately. No merge, no sync. |
| Analytics | Per-chat events no longer come from the server. | The app sends counts (turns, durations, outcomes, no ids of chats) under the analytics choice. |
| GitHub wake-ups | A local chat has no cloud record, so a pull request event cannot wake it. | **[?]** They do not apply today, since a local chat's branch is not pushed until Move to cloud. After the move the cloud chat gets them. |
| Debugging a user's local chat | We cannot see it. | Intended. The app keeps content-free logs; the owner debugs their own data in the app. |
| Cloud chats of a repository project | Unchanged. | None. |

## 6. Import: one kind of chat

Today **[V]**:

- Step one lists sessions and makes stub chats in the store
  (`ChatStore.importStubs`: title, folder, `bulkImport.key`, `history:"pending"`),
  step two reads each history (`agent-session-import.ts`, `agent-sessions-pool.ts`,
  `heavy-read.ts`, `src/local-sessions/*`). Auto-sync adds new sessions
  (`session-sync*.ts`, `use-session-sync.ts`). The store already holds these
  as chats with `meta.importedFrom`.
- The page treats them as a separate set: `ImportedSessionsFeed`,
  `importedChatGroups`, `importedThreadRows`, `importedSidebarChat`,
  `importedFolderProject` (a synthetic project, `imported:<folder>`),
  `importedRowNote`, `withoutImported`, `onOpenImported`, a hide flag
  (`hiddenAt`).
- The first message goes the "continues imported" way: `continuesImported`,
  `importId`, `allowChatFolder` on first send, and the send **creates the
  server record** at that moment (`registerContentFreeTurn` with `newChat`).

Target:

- An imported session is a chat in the store from the moment it is listed.
  It has a `home` (the folder group), a title, a time, and no route. The
  first turn picks the route like any new chat on that folder.
- It appears in the same list function as every chat. `importedFrom` is a
  provenance tag shown in a tooltip; `bulkImport.history` (`pending` or
  `missing`) is shown only while it is true. Nothing is grouped, sorted or
  opened differently.
- The first message uses the ordinary send. The folder is allowed by the same
  check every first send in a not-yet-allowed folder uses (still there, not too
  broad; `allow-chat-folder.ts`, `chat-folder.ts` **[V]**). There is no server
  record to create.
- Auto-sync, hide (archive) and idempotent keys stay: they are import
  behaviour, not a separate kind of chat.

Concrete deletions (phase 1 in section 8 removes them):

- `src/domain/session-import-view.ts`: `importedChatGroups`,
  `importedThreadRows`, `importedSidebarChat`, `importedFolderProject`,
  `withoutImported` (keep the import card's view helpers).
- `src/features/workspace/imported-sessions-section.tsx`, the `importedRows`
  state and `importedById` in `project-sidebar.tsx`, the `imported` branches in
  `chatRow` (source icon removed already, the Archive button, the open
  handler), `onOpenImported`.
- `continuesImported` and `importId` in `session-source.ts`,
  `workspace-home.tsx`, `local-session-source.ts`, `chat-requests.ts`; the
  special decline message "This session could not be continued on this computer."
- The synthetic `imported:<folder>` project and `localPlace.importedChat`.
- The older web-to-cloud continue-a-session flow is a different feature and
  stays (`features/local-import/continue-*`).

## 7. Existing data and the order of changes

### 7.1 What exists now

On the owner's development database (the owner is the only user on the
rollout; production has none of these tables yet, see 7.4):

- `agent_session` rows with `content_home='device'`: local chats and computer
  Y² chats; their content-free `api_turn` rows.
- `project` rows with `kind='folder'` (one was made today).
- `local_device.capabilities` with folder names, paths and repositories.
- `local_chat_inbox` rows (transient, minutes).
- Older chats with `execution_place='device'` and `content_home='account'`:
  content in the account, "stored in account" per the 2026-12-02 decision.
  They are not touched by this change; they stay readable as cloud-kept
  chats, and Move to computer brings one home **[V]** (the earlier decision
  says existing chats are not migrated).

On the computer: the store holds the content of every content-free chat
(`content_home='device'` is exactly the set the server refuses content for
**[V]**), under the same chat ids.

### 7.2 What the app does at first launch after the change

1. Asks `/box/v1/device/local-first`. The answer gains `localOnly: true`
   (**[I]** a new field). Without it the app behaves as today.
2. For each store chat that has a server record, marks `meta.serverRecord =
   "retiring"`. Local-only chats created from now on never get one.
3. Sends one device-authenticated request, `retire-records` (**[I]** new
   endpoint), naming nothing but the device. The server deletes, for that
   user and device only: `agent_session` rows with `device_id` = this device
   and `content_home='device'` (their `api_turn` rows go with them by
   cascade), and `project` rows of `kind='folder'` of this user that no cloud
   chat uses. It answers with counts.
4. On a count answer, marks the chats `retired` and stops showing any
   "registered" state.
5. Sends a capabilities report without folders. The server overwrites the
   stored value.

Deleting an `agent_session` row looks safe for its children: every foreign
key to it that I could read on one line carries `on delete cascade` or `on
delete set null` **[V]** (`supabase/migrations`, 31 references). **[?]**
Definitions that span lines were not checked; run the delete on a throwaway
database with representative data before the first real run.

Cloud-side effect: the cloud Y² stops listing those threads. Chat ids in the
store do not change.

### 7.3 Order, so old apps and old servers keep working

1. **Server, additive, no migration.** Add the hub ops (`list`, `chat.send`,
   `chat.stop`, `chat.place`), the `retire-records` endpoint, and the
   `localOnly` answer (off for everyone until phase 3 ships). The `hello_ack`
   frame gains an `ops` list so a client can tell what a hub supports. An older
   app ignores all of it.
2. **App.** The new app uses local-only mode only when the server says
   `localOnly`. Against an older server (no answer, or `false`) it behaves as
   today: new app, old server, nothing breaks.
3. **Web.** The web reads the list through the relay when `localOnly`; the
   database path stays until step 5.
4. **Switch.** Turn `localOnly` on for the owner. The app runs section 7.2.
5. **Remove the old paths** after every app in use is on a version that
   understands local-only (the owner's own installs; `routes/api/version.ts`
   can carry a minimum version **[?]**): the server's claim queue, inbox, content-free port
   handlers, triggers and columns (7.4).

An **older app against a newer server after step 5** is the one case that
breaks, because the claim and registration endpoints are gone. It is
prevented by the minimum-version check, not by compatibility code.

### 7.4 Migrations this implies (names only; none written, none applied)

Production migrations are run by the owner in their own terminal, one file at
a time, and agents never touch the production Supabase project
`vpxypoluphsggiqbfhse`. The development database changes only when the owner
asks.

- **Not needed in production if the owner decides before applying them.**
  `docs/desktop-deploy-handoff.md` lists these as pending in production and
  not applied there: `20261201090000` and `20261201090100`
  (adopt branch), `20261202120000` (Y² per computer), `20261203030000` and
  `20261203030100` (content home and its triggers), `20261205000000` (folder
  project). In the target, new code does not read any of them. Skipping them
  means production never holds the record shape this document removes.
  `20261121200000`, `20261121200100`, `20261121200200`, `20261130110000`,
  `20261202130000` and the pairing and key columns of `20261203020000`
  (`public_key`, `remote_reads`, `hub_connected`) are still needed.
  `local_chat_inbox` in `20261203020000` is not needed. Because that file
  also holds the needed columns, it would be split before production.
  `20261206010000` (consent) is unrelated and stays.
- **Cleanup on the development database** (and on production only if any of
  the files above was applied there), after the removal in step 5, each its own
  file, each idempotent:
  - `<ts>_local_only_drop_content_home.sql`: drop the six
    `*_no_device_content*` triggers and the `refuse_device_*` functions, the
    `content_home` columns and their checks on `agent_session` and `api_turn`,
    and the table `local_chat_inbox`.
  - `<ts>_local_only_drop_device_placement.sql`: drop `agent_session.device_id`,
    `device_folder`, `device_adopt_branch`, the check
    `agent_session_device_placement`, the index
    `agent_session_one_computer_y2`, `api_turn.device_id`, and `'device'` from
    `api_turn_executor_check`. Keep `execution_place` only if a cloud feature
    still reads it **[?]**.
  - `<ts>_local_only_drop_folder_projects.sql`: delete `kind='folder'` rows
    (already gone after `retire-records`), drop `kind`, `local_folder_id`,
    `project_kind_shape`, the index `project_local_folder`, and restore `not
    null` on `repository_id` and `installation_id`.
  - A data step (not a migration file): `update local_device set capabilities =
    capabilities - 'folders'`, run once by the owner or by the app's own
    report.
- Each file starts with the repo's `lock_timeout` and `statement_timeout`
  lines. Take a backup of the affected rows first (a `pg_dump` of
  `agent_session`, `api_turn` and `project` for the user). The local store is
  the truth for content, so a dump is for the record shape only.

## 8. Phases

Smallest independently useful slice first. Each phase keeps everything that
works today working.

### Phase 1. One list, one open path (app only, no server change)

- **Changes:** the app lists chats from the store, imported or not, through
  one function; imported rows lose their special code (section 6); the first
  message of an imported chat uses the ordinary send; the folder choice and
  allow check stay. The server's record is still created at first send, as for
  every new chat today.
- **Stays working:** all cloud chats, web reads, Move to cloud, Y².
- **Verified by:** unit tests for the list function and the send path; a
  hidden real app (throwaway profile, database, scripted model) importing
  fixture sessions, opening one, sending a first message, switching threads
  (the recorder under `scripts/ademark/switch-paint-proof.ts`), search, hide;
  no real-model run needed.
- **Rollback:** revert the commit.
- **Owner's go:** none (desktop code, no deploy).
- **Status (done, branch `phase1-one-list`):** the list function is
  `src/domain/local-thread-list.ts`; the sidebar, search, filter, open and send
  read only it; the imported-rows plumbing is deleted (see
  `docs/local-execution.md`, "One list for this computer's chats"). The doc's
  assumption that the first message has "no server record to create" is for
  phase 2: in phase 1 the first send still makes the folder's project and the
  chat's record, as every new chat does. Imported rows now carry a model chip
  when the session named a model (new: the history reader returns it, the store
  keeps it in the sealed meta). Proof: `scripts/ademark/local-list-proof.ts`.

### Phase 2. Local-only turns in the app window (flag, dev only)

- **Changes:** the standalone turn session (4.2); sends from the app window
  skip registration, renew, checkpoint, finalize and history when the user is
  `localOnly`; the device ports get local answers; the capability report stops
  sending folders; Y² and projects still use their records in this phase, so
  local-only Y² waits for phase 4.
- **Stays working:** cloud, web reads for users not `localOnly`, everything
  for a user without the flag.
- **Verified by:** unit tests for the session; the existing
  `device-turn-e2e` style tests; a hidden real app running a scripted-model
  turn with the server unreachable (offline) and the app still producing the
  reply; one real local Codex turn and one real Claude Code turn with the
  person's own logins (the only real-model run in this phase, because the
  login routes cannot be scripted).
- **Rollback:** the flag off; the registration code is still there.
- **Owner's go:** enabling the flag for the owner's dev account is the
  owner's call; no deploy.

### Phase 3. The web reads and writes through the relay

- **Changes:** server hub ops (section 4.3) and `retire-records`; web
  "Computers" section and list; `chat.send`, `chat.stop`, `chat.place`; the
  sealed inbox row and the claim queue no longer used for `localOnly` users;
  folder names removed from what the web shows from the server.
- **Stays working:** the database path for users not `localOnly`.
- **Verified by:** unit tests for envelopes, args, sizes and refusals;
  the dev hub (`scripts/dev-device-hub.ts`, `device-runner-real-hub.test.ts`)
  with a hidden app and a browser page: list, open, send, stop, place, offline
  computer, reads off, replay, oversized frames, two viewers; a Cloudflare
  deploy rehearsal is the only step that cannot be proven offline.
- **Rollback:** `localOnly` off per user; old paths still present.
- **Owner's go:** **yes**, for the server deploy (through the production
  session) and for any production data step.

**Status (built, not deployed).** The hub ops `list`, `send`, `stop`, `place`
(not `chat.send` and so on: the envelope's op is letters only), the web
Worker's computer door and a `deviceId` on chat reads, the computer's answers,
the web "Computers" section, and Stop and sends from a browser are built and
tested; see `docs/local-execution.md`. Corrections to this document found in
the code: the ops are named `list`, `send`, `stop`, `place`; `place` only
reserves a chat id (the chat exists at its first send, which carries the
project and the folder's opaque id); the remote-starts setting stays in the
account and the Worker signs it into the arguments (the computer has no copy);
the legacy inbox and claim queue are not removed here (they serve chats the
database already holds until phase 6); `retire-records` is phase 6. Not built:
starting a new chat from the web composer (project and folder picker for a
local-only user) and web attachments. **Proved in a hidden app and a browser
page:** list, open live, a send typed in the browser answered on the computer,
Stop from the browser, the computer off (offline, no chats, a send refused,
nothing queued), reads off, zero database rows for the chat and no folder name
or path in the server's capabilities. Two viewers and another user's refusal
are covered by unit tests only. **After a deploy the owner must check** (a
Cloudflare rehearsal cannot be done offline): the web Worker and the hub both
carry `YTIMESY_LOCAL_ONLY` (the hub refuses the ops without it), the hub's
`hello_ack` lists the ops, a signed-in browser lists the computer, a read of a
chat is approved on the computer the first time, an off computer shows
offline, and the `local_device.capabilities` of the owner's computer has no
folders after its next heartbeat.

**Status update (phase 3 finish).** Built since the first cut: a browser starts
a new chat on a local-only computer (the composer takes the computer's folders
from its own live list, by name, with the opaque id standing where a path would;
`place` reserves the chat id, the first message goes sealed with the same
folder id; the computer maps the folder to its own local project, never to a
project id the web named; the empty draft row the page made is removed; a
computer whose starts are off answers with the plain line "New chats from other
devices are off on this computer. Turn them on in the app's Settings."); files
and images are refused when attached for such a chat, with one line (text only);
the server stores no `folders` key at all for a local-only computer (an older
reader gets an empty list from the schema default); two viewers and another
user's refusal are proved in a hidden app and a headless browser. **Proved
(hidden app, headless browser, `web-computers-proof.ts --until web`):** a second
page of the same user reads the same chat and sees a message the first sent;
a second signed-in user gets 404 `computer-gone` for list, read and send and
sees nothing of the computer; with remote starts off the composer lists the
computer as "Remote off" and a send is refused with the plain line above; with
them on a new chat started in the browser exists on the computer (its store
lists it), has no `agent_session`, inbox or turn row on the server, leaves no
growth in the user's `agent_session` rows (the draft is removed) and is listed
under the computer. **Not proved / open:** after the first message of a new
chat started in the browser the page showed the Super agent view instead of the
new chat although the chat was on the computer and listed (the reply was not
seen in the page in three runs); `openChat` is now called after the first send
and the run after that change still ended on the Super agent view. This is the
one open defect of this cut. The hub's inbox and claim pieces stay for chats
the database already holds (phase 6).

**Privacy audit before the first web read of a local-only chat.**
- *The relay.* The hub Durable Object has no logging of its own; it keeps
  counters (messages, presence and offline writes, pending reads), the
  computer's presence row, a nonce table with expiry for replay protection,
  and the in-flight request in memory only. A chat's list, text, a sealed send
  and its answer pass through the relay's memory as frames and are not stored.
  The web Worker and the edge Worker have Cloudflare observability on
  (`wrangler.web.jsonc`, `wrangler.edge-executor.jsonc`), which records request
  metadata (method, path, status, timing); the computer door's path carries no
  chat id or folder (those are in the body), and our code does not log bodies
  or arguments on these routes (checked by search of the hub, the routes and
  both services). The edge Worker's traces are on and sampled by Cloudflare;
  whether trace spans include request bodies was not verified.
- *Crash reports.* The Electron crash reporter uploads a Chromium minidump
  only when the person allowed sharing and the app holds a token; the upload
  URL carries the install id, the app version, the surface and the token; no
  extra annotations (`extra: {}`). What a minidump can hold of process memory
  (fragments of a chat shown on screen) was not inspected. JS error reports go
  through the diagnostics reporter with path redaction (not re-audited here).
- *What the server holds of a local-only computer:* its name, platform,
  version, last seen, running count, public sealing key, the two settings,
  `capabilities` (providers and model ids; an old stored value may still hold
  `folders` until the next heartbeat overwrites it).

**Audit findings (phase 3 finish).**
- *Edge Worker traces.* `wrangler.edge-executor.jsonc` has
  `observability: { enabled: true, traces: { enabled: true } }` with no
  `head_sampling_rate`, so every invocation is traced; `wrangler.web.jsonc` has
  logs only (`observability: { enabled: true }`). Cloudflare's own spans record
  method, URL and timing; our code attaches no body or argument to a span or log
  on the live routes (no `console.*` in the hub, the two services or the route
  files). Whether Cloudflare's automatic fetch/binding spans capture request
  bodies is documented as off by default but was **not verified** against a
  deployed Worker; check one trace after a deploy.
- *Minidumps.* `crashReporter.start` uploads only when sharing is on and a
  token is held, `extra: {}`, `compress: true`. A Chromium minidump holds thread
  stacks and registers and may hold fragments of memory near them; Electron's
  API has no switch to drop stack memory, so a chat shown on screen can appear
  in a dump in principle. **Not inspected** (no dump was opened). The privacy
  page and the app's choice card should say a crash report can contain fragments
  of what was on screen (copy to be decided by the owner). Not changed in code.
- *JS error reports.* Strict by construction (`diagnostics-event.ts`: no field
  can hold a message, URL or body; stacks reduce to our bundle's files). One
  leak path found and fixed with a test first: a frame from a file in the
  person's own project under a `src/`, `dist/` or `assets/` folder was kept
  as `src/billing/charge.ts`; local files now count as ours only inside the
  packaged app (`app.asar/`) or as one of the desktop bundle's own `dist/`
  files. The stack never carries a message line.

### Phase 4. Projects and Y² on the computer

- **Changes:** folder groups and the computer Y² live in the store; the server
  stops creating folder projects and computer Y² rows for `localOnly` users;
  the cloud Y² covers cloud threads only; the web shows each online
  computer's Y² from the relay.
- **Verified by:** unit tests; hidden app: open a folder, Y² appears, it
  answers with a scripted model reading local threads; web page shows it
  while the computer is online and not when it is off.
- **Rollback:** flag off.
- **Owner's go:** none for the code; deploy with phase 3 or later needs a go.
- **Status (built, flag off by default):** local projects in the store, the
  page's one project list, chats listed under the local project of their
  folder, no server call for a `local-` id, the server refusing folder projects
  for a local-only user, and the computer Y² of a local project: a chat of the
  store listed from its project (role y2), a `LocalYSquaredSource` of the
  project's threads, `projectYMode` and the whole `ySquared` port answered on
  the computer (`local-y-squared.ts`), and no computer-Y² row made by the server
  for such a user (`projectYSquaredSet`). A new chat in a local project makes no
  server session (`startNewChat` skips it for a `local-` id). **Not built:**
  the Y² starting, messaging, stopping or archiving other threads and
  scheduling wake-ups (the port refuses them with one line); a local Y² for a
  repository project (the server's projects have no folder in the store; with
  the mode on they keep the server's computer Y² they already have, and the
  server makes no new one); and an empty server "New session" row is still made
  by `startNewChat` for a repository project's new chat (the place, cloud or
  this computer, is chosen after the id exists). The web's view of all of this
  is phase 3.
- **Fix (2026-12-11):** a new chat's first message on this computer made no
  project when its folder had none (the composer's "Add project folder…"
  only allows the folder): the chat went under the selected server project,
  whose Super agent runs in the cloud and never sees it, and the folder got
  no Super agent. Now the first message makes the folder's project (with its
  Super agent) and the chat is sent under it; the page never notes a server
  project for a chat that ran here alone; listing the projects makes the
  project of a folder whose earlier chats have none; and the store lists such
  a chat under its folder's project before a server project its empty draft
  row was listed under (desktop). Proof: `scripts/ademark/super-agent-proof.ts`.

### Phase 5. Move to cloud and Move to computer on the new model

- **Changes:** the server creates the cloud chat at the move (4.6); Move to
  computer deletes the cloud chat after the app has written the local copy.
- **Verified by:** the existing `cloud-toggle-proof` style script against a
  throwaway stack; unit tests for the server steps; a failed upload leaves
  nothing on the server. A cloud **reply** after a move needs a server-side
  model, so that check is a real-model run on the owner's dev stack with their
  keys (needs the owner's consent).
- **Rollback:** the old flip path remains until phase 6.
- **Owner's go:** the real-model run.
- **Status (built, behind the local-only flag; nothing deployed):** a local-only chat's Move to cloud CREATES the cloud chat at the move through a new device-identity route (`/box/v1/device/move`, ops `stage`, `commit`, `abort`, `secret`, `read`, `delete`). History is staged in a new table `device_move_staging` (migration FILE `20261208000000_device_move_staging.sql`, for the owner's review, not applied anywhere but throwaway databases) and the commit makes the chat whole in one transaction, so a failed or refused move leaves nothing on the server. Move to computer reads the cloud chat, writes the local copy first (`ChatStore.adoptCloudChat`) and only then deletes the cloud chat. Shown in a hidden real app: created whole at the move, only the approved file and the secret name reached the cloud, a failed push and a missing cloud answer leave nothing. Not shown: a declined native confirmation, Move to computer in a real app, the Cloud toggle click, and a cloud reply after the move (needs a server-side model on the owner's dev stack). Details: `docs/local-execution.md`, "Move to cloud and Move to computer for a local-only chat".
- **Doc corrections found while building:** (1) the old flip and its trigger exemption stay until phase 6 for users without the flag; a local-only user never reaches them; (2) the commit looks for the user's own project of the pushed repository by name before asking GitHub, because a local-only chat has no project of its own to inherit; (3) section 2.5 says Move to computer "deletes the cloud chat": a failed delete keeps both copies (same chat id) until it succeeds, which the page shows as one row from the server and one from this computer until then; (4) the model's own message history is not carried by the move in either direction (only the public items): a moved chat's next turn rebuilds from the items.

### Phase 6. Retire and clean up

- **Changes:** run section 7.2's retire for the owner; remove the old server
  paths (claim queue, inbox, content-free port handlers, `local-settle.ts`,
  `local-chat-visibility.ts`, `content-free-turns.ts`, `device-move.ts` flip
  and abort) and the client code that depended on them; update
  `docs/local-execution.md`, `desktop-known-limitations.md`,
  `desktop-deploy-handoff.md` (the pending migration list) and the privacy
  page's claims (the claim texts in the earlier design's section 1 become
  simpler: nothing about a local chat is stored by ytimesy); the cleanup
  migrations of 7.4.
- **Verified by:** the full test suite, the first-paint check, the bundle
  check, a hidden app against the final server, and a dry run of each
  migration on a throwaway database copy.
- **Rollback:** this is the one irreversible phase. The pre-run dump and the
  store are the way back; the backup branch of the code is the other.
- **Owner's go:** **yes**: migrations and any production data. Never by an
  agent against production.

## 9. Open questions for the owner

1. **Helper chats (subagents) in local chats.** They are off today for chats
   whose content stays on the computer. Local-only keeps them off in the first
   cut. Bringing them back means helper chats in the store, started by the
   computer, and the Y² and background-task tools that assume server rows.
   Recommendation: leave them off through phase 4, then design them as a
   separate piece on the store.
2. **Cloud Y² and local threads.** Accept that the cloud Y² no longer sees
   them? Recommendation: yes; the computer's Y² is the one that should.
3. **Backup.** No silent sync. Recommendation: an explicit export of a chat
   or all chats, and a clear line in the privacy text that a lost computer
   loses its local chats unless moved to the cloud.
4. **Production migrations.** Decide before applying the pending list in
   production. Recommendation: skip the six files in 7.4 and split
   `20261203020000` so production never holds the record shape.
5. **Web start of a new local chat** (`chat.place`). Keep behind the remote
   starts setting (off by default)? Recommendation: keep.
6. **Attachments from the web to a local chat.** The old inbox cap was 256 KB
   sealed. Recommendation: text only in the first cut; files from the web
   later, as chunked sealed blobs.
7. **Analytics.** The app sends content-free counts under the person's choice.
   Recommendation: yes, and nothing that names a chat.
8. **Minimum desktop version.** Add a server-side minimum before step 5 of
   7.3. Recommendation: yes.
9. **A computer's name** is shown on the web. Recommendation: keep (the person
   chose it) and let them rename it.
10. **Privacy audit.** This design makes the server's remaining view small, but
    two things still need an exact list: what the relay logs while a request
    is in flight, and what crash and error reports contain. Recommendation: do
    the audit in phase 3, before the first web read of a local-only chat.
