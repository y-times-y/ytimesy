# Transcript storage: the guarantee, the shapes, the stages (design, 2026-11-30)

Status: stage 1 is built, tested and **not applied, not enabled, not
deployed**. Branch `ytimesy/transcript-append-rows`. Every stage below needs
the owner's approval before it touches production.

## The guarantee (the invariant)

> The bytes the database writes for one transcript append, progress update or
> finalize are O(the data written), independent of how long the chat already
> is. No item is larger than 8 KB inline. No code path loads a whole chat
> except an explicit export.

Measured (WAL per progress write, PGlite with the real migrations,
`transcript-write-invariant.sql.test.ts`, chats of 10 / 1,000 / 100,000 items):

| Writer | 10 items | 1,000 | 100,000 |
| --- | --- | --- | --- |
| today: rebuild `agent_session.items` | 1.2 KB | 8.7 KB | **546 KB** (x460) |
| tail column (`items_tail`) | 2.9 KB | 2.3 KB | 1.7 KB |
| appended rows (`agent_session_append_items`) | 3.2 KB | 2.2 KB | 1.9 KB |

The test fails if a tail or row write grows with chat length (limit 1.5x plus
2 KB, always under 64 KB), and pins the legacy growth so it notices if the
measurement stops working. `transcript-storage-guard.test.ts` is the CI
ratchet: no new statement may rewrite or read the whole column
(lists only shrink).

Real Postgres 17 (Docker, 2 CPUs, 2 GB, shared_buffers 512 MB, 205 chats: 200
of 2,000 items and 5 of 6,000 items of 3.5 KB, 430k rows, 20% of writes on the
big chats):

| Writer | clients | writes/s | WAL per write | p50 / p95 / p99 | |
| --- | --- | --- | --- | --- | --- |
| rows | 4 | 5,000 | 0.8 KB | 0.5 / 0.8 / 1.7 ms | session row 99.7% HOT updates |
| rows | 50 | 4,483 | 0.8 KB | 4.3 / 56 / 74 ms | |
| legacy rewrite | 4 | 13 | **358 KB** | 31 / 1,603 / 2,431 ms | |
| legacy rewrite | 50 | -- | -- | -- | **Postgres was OOM-killed** (2 GB) |

Equal work, 10,000 progress writes: legacy 3.4 GB of WAL, rows 8 MB (450x).
A 50-writer burst of the legacy statement on a 2 GB instance kills it; Micro
has 1 GB. The whole-array rewrite is a stability risk, not only an IO cost.

## The shapes

1. **Items are rows.** `agent_session_item(session_id, position, kind,
   item_id, starts_turn, item jsonb, rev)` is the transcript. Writers call
   `agent_session_append_items(session, from_position, items)`: it upserts
   only rows whose content changed, deletes rows past the end, and updates the
   session row's revision (one small HOT update; `items` is not touched). A
   progress write replaces the streaming item's row, never the chat.
2. **Nothing large is inline (stage 4).** `src/domain/transcript-offload.ts`
   is the single choke point (built, tested, not wired): every string over 1 KB
   (canvas HTML, tool output, command output, file contents, data: images,
   over 1 KB from any item) goes to R2 as an immutable, content-addressed,
   deduplicated blob `transcript/blobs/<sha[0:2]>/<sha256>`; the item keeps
   `{ $blob: { sha256, bytes } }`. An item written is at most 8,192 bytes
   whatever feature made it (test: no input above the limit). Readers
   rehydrate lazily (`rehydrateItem`); a missing blob leaves the reference.
3. **Tool results older than the turn** are stored as a capped excerpt (2 KB
   per kind, a table) plus the blob reference; the model re-reads fresh data
   by calling the tool again.
4. **Streaming** coalesces in memory (the chat-sized window already
   deployed) and writes the latest tail once per interval as an upsert of the
   changed rows: O(delta).
5. **Hot and cold (stage 6).** Items older than N days of an idle chat are
   compacted into immutable R2 segments (e.g. 500 items, zstd JSON lines)
   with one index row per segment (`first_position`, `last_position`, key,
   sha256); `agent_session_item` keeps only the hot rows. Database size is
   bounded by activity, not history. Readers page across both through the one
   helper (hot rows, then segments).
6. **Paging.** Every reader asks for a position range with a limit; the shared
   helper has no "all" form. A test lists every whole-chat read and the guard
   ratchets it to zero except `exportChat`.

## Capacity model (measured and assumed)

Measured today (read-only, production, 2026-10-27 to 2026-11-30): 295 GB of
WAL, 98% from statements that rewrite the whole chat; one chat (6,988 items,
21 MB) is 85% of the rewrite volume. The same shape holds in the other big
chats: the 10 largest are 2.3-8.2 MB of items; tool calls are 34-85% of their
bytes, canvases 0-52%, text 9-25%.

At 100 users (assumptions marked): ~5,000 transcript writes a day per active
user (today's heaviest user does about that), 500k writes a day, rows at
<= 2 KB each = **~1 GB of WAL a day (12 KB/s)**, against ~9 GB/day measured
for a handful of users today, and legacy at 100 users would be hundreds of
GB/day. **Not yet covered:** `api_turn.messages` (the model history) is also
rewritten whole by every checkpoint (3.3 MB each, 1.7 GB/day today): stage 7
moves it to appended segments with the same rule; until then the 100-user
figure above excludes it.

Compute: Micro baseline 11 MB/s, 500 IOPS; Small 22 MB/s, 1,000; Medium 39
MB/s, 2,000; Large 79 MB/s, 3,600 (Supabase docs; burst to 261 MB/s for
short periods from the IO budget, which is what ran out).

## Safety nets (stage 5)

- **Budget view.** An hourly snapshot (a pg_cron job writing
  `db_write_budget(hour, wal_bytes, top_chats jsonb)` from `pg_stat_wal`, the
  `agent_session` revision deltas and `pg_stat_statements`): WAL MB/hour, top
  chats by write volume, rows per chat. Alert at 60% of the compute's IO
  baseline.
- **Circuit breaker.** Per chat, writes above N MB/min (counted in the writer
  from bytes it sends, which the invariant makes small) switch that chat to
  coalesced writes (one per 10 s) and flag it; a runaway chat cannot exhaust
  the shared budget.
- `db.wait` log lines (deployed on `ytimesy/interactive-db-pools`) already
  name a query that waited >100 ms for a connection.

## Stages, what each deploys, and how each rolls back

0. **Done and deployed:** chat-size-aware progress windows (build 183fba8c).
1. **Code, flag off (this branch).** The shared reader helper
   (`session-items-sql.ts`), `agent_session_append_items`, the tail, the
   offload planner, the invariant test and the CI ratchet. *Deploys:* code
   only. *Rollback:* none needed (no behaviour change).
2. **Migrations** `20261129240000_*` (tail columns, effective-items function,
   triggers, fold) and `20261130000000_*` (append function): additive,
   nullable, `lock_timeout` 5 s, no rewrite. *Rollback:* leave them (unused).
3. **Dual write, one chat.** A per-chat switch (a nullable column the writers
   read) turns on rows/tail for a throwaway test-account chat: progress,
   checkpoint, finalize, queued messages, stop, a failed turn; compare rows,
   `agent_session_effective_items` and the column after each; the column stays
   written at turn end (fold). *Rollback:* switch off; finalize or
   `agent_session_fold_tail(id)` folds any tail.
4. **Super agent chat.** Nothing to backfill (rows mirror all 6,988 items).
   Switch it on between turns; watch WAL per write (5-8 MB to ~2 KB) and
   `db.wait`. *Rollback:* as 3.
5. **New chats**, then **all chats** in batches of ~50, 15 minutes apart,
   oldest-idle first, while the budget view stays under 60%.
6. **Offload** (R2 blobs) for new items: writers pass through
   `offloadItem`; readers rehydrate. Existing canvases/tool results move in a
   separate backfill: batches of 20 items, each read back and its sha256
   verified before the item is replaced, a backup of the original items to R2
   first, a pause between batches sized from the live WAL rate. *Rollback:*
   rehydrate and rewrite (blobs are immutable, never deleted before the
   stage is closed).
7. **Cold segments** and the same rules for `api_turn.messages`,
   checkpoints (`session_checkpoint`), usage rollups, interruption events and
   the outbox: each table moves to append-only rows or segments with its own
   invariant test. Smaller writers found in the survey (turn_runner_box
   heartbeats, conversation_delivery, infrastructure_usage_total) are already
   HOT updates of tiny rows (0.1% of WAL) and stay as they are.
8. **Drop** the legacy column's writers only after weeks of stage 5 with the
   flag-off rollback unused.

At every stage: reads work on both formats through the one helper; the column
remains readable until stage 8.

## Update 2026-11-30 (night): the turn's own writes are O(the turn)

Built, tested on PGlite with every real migration and on Docker Postgres 17, and
**not applied, not deployed** (migrations `20261130090000_transcript_rows_source.sql`
and `20261130100000_api_turn_message_rows.sql`, both additive).

- The tail columns are no longer written; there is no `YTIMESY_TRANSCRIPT_TAIL`
  and no per-chat switch. `agent_session.items` is the chat's **base** array;
  everything after it is rows of `agent_session_item`. The chat is
  `agent_session_effective_items(s)` = base `||` rows at positions past the
  base's length. A send appends its message as a row (`agent_session_append_rows`);
  progress, checkpoints and finalize replace the turn's rows
  (`agent_session_write_turn_rows`) in one statement that locks the chat row and
  stamps the next revision. Writers of the whole array (restore, stale-turn
  sweeps, a replaced card, an edit) build it from the effective chat; the mirror
  trigger makes the rows equal to it and removes any row past its end.
- A recovery point stores no transcript (a pointer: the message id; the
  transcript before it is the chat's rows before the message, read at restore).
- The model history `api_turn.messages` is the turn's base; later messages are
  rows of `api_turn_message` from `messages_cut` on
  (`api_turn_effective_messages`, `api_turn_message_count`). A checkpoint or
  finalize sends only the messages after the part its process already saved
  (the first write of a resumed turn sends the whole list once).
- `agent_session.items_len` / `items_base` (nullable) keep the array's length
  and the position from which the rows, not the array, are the chat (a
  whole-array write in the middle of a turn leaves the array holding the turn's
  items as they were; the turn's next write lowers `items_base` to its first
  position). `waiting_on` is computed from the rows after the last turn start by
  an after-trigger (the old before-trigger read the whole array, 140 ms at
  100,000 items, on every change of `turn_status`).
- Measured, Docker Postgres 17 (2 CPUs, 2 GB), `scripts/loadtest/turn-cost.ts`,
  median per write on a chat of 100,000 items (17 MB) with a model history of
  10,000 messages (4.5 MB); the machine was shared, so read the ratios:

  | write | WAL before | WAL after | database time before | database time after |
  | --- | ---: | ---: | ---: | ---: |
  | enqueue (a send) | 28.7 MB | 5.1 MB (the history copy, below) | 1,489 ms | 126 ms |
  | checkpoint | 5.3 MB | 2.1 KB | 97 ms | 1.7 ms |
  | finalize | 28.9 MB | 2.2 KB | 5,239 ms | 2.0 ms |
  | progress | 2.5 KB | 1.9 KB | 0.8 ms | 0.3 ms |

  On a chat of 10 items the same writes are 16 KB / 8 KB / 20 KB / 2.5 KB before
  and 12 KB / 2 KB / 2.1 KB / 1.9 KB after. `turn-cost-invariant.sql.test.ts`
  pins the invariant in the suite (10 / 1,000 / 100,000 items, and 10 / 1,000 /
  10,000 messages).

## Not built yet (be clear)

The **send still copies the base turn's model history** inside the database
(`api_turn.messages` of the new turn = the turn it continues + the new messages,
O(history), 4.5 MB at 10,000 messages). Removing it needs the new turn to
reference its base instead of copying (a chain resolved in
`api_turn_effective_messages`, with compaction keeping referenced turns, or a
chat-level message log); not done. Also not built: R2 store adapter and
rehydration in the session view; cold segments; the budget view and breaker; a
background job that folds rows into the base array of idle chats (readers pay
for the rows past the base, writers never do).
