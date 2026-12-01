# Transcript appends without rewriting the chat (design, 2026-11-29)

## Why

A chat's transcript is one `jsonb` array in `agent_session.items`, mirrored
row by row into `agent_session_item` by a trigger. Every progress write,
checkpoint, send and finalize rewrites the whole array. Measured on
session-local copies of the production design in the development database
(`.ytimesy/speed/items-bench.mjs`, server-side time):

| Chat | Append one item | Of which: the column rewrite | The mirror trigger | One-row insert |
| --- | --- | --- | --- | --- |
| 1,000 items (1.3 MB) | 7-19 ms | ~10 ms | ~5 ms | ~1 ms |
| 6,000 items (7.5 MB) | 166-239 ms | ~86 ms | ~80 ms | ~1 ms |

In production these writes average 0.25 s (progress), 0.47 s (checkpoint),
0.9 s (send) and 1.3 s (finalize) (`pg_stat_statements`, since 2026-10-27).
Each holds one of Hyperdrive's origin connections for that long, which is
how turn writes starved people's clicks on 2026-11-29.

## Change

1. `agent_session_item` becomes the transcript's source of truth for
   appends: a write that only adds items (or replaces the tail an open turn
   owns) inserts or upserts those rows and bumps `items_rev`, in one
   statement, without touching `agent_session.items`.
2. `agent_session.items` stops being written by the hot paths
   (`publishApiTurnProgress`, `checkpointApiTurn`, `finalizeApiTurn`, the
   send's insert). The mirror trigger stays for the remaining writers until
   they move.
3. Readers move to rows: the transcript page and delta reads already do;
   the remaining ~68 statements in 29 files that read `items` whole (turn
   history seed, settled-turn columns, crew and sidebar facts, recovery,
   exports) read rows (or an aggregate of them) instead, one module at a
   time behind a per-chat `items_source` flag, so a chat is either wholly
   on rows or wholly on the column.
4. Backfill is not needed: the mirror already holds every chat's rows.

Expected: an append on a 6,000-item chat goes from ~170-240 ms to ~1-3 ms,
whatever the chat's length, and a turn write holds a connection for a few
milliseconds.

## Status of the tail slice (2026-11-30)

Built, tested on PGlite (`transcript-tail.sql.test.ts`, 11 tests: tail
writes leave the big array untouched, rows follow, growth and shrink,
idempotent writes, fold, crash before commit, a zombie writer after the fold,
revision stamps, paging by rows equals the effective chat) and **not
applied, not deployed**:

- `supabase/migrations/20261129240000_agent_session_items_tail.sql`:
  additive nullable `items_tail` / `items_tail_from`, `agent_session_effective_items`,
  the tail-to-rows trigger and `agent_session_fold_tail`. No backfill: the rows
  mirror already holds every chat (the 6,865-item Super agent chat included),
  and a chat takes a tail at its next turn.
- `YTIMESY_TRANSCRIPT_TAIL=1` (off): progress writes and checkpoints of a turn
  in the new shape write the tail; finalize writes the folded array and clears
  the tail (the one rewrite per turn).

Not safe to switch on until these move (each reads or rewrites the whole
column and does not know the tail): `REPLACED_ITEM` (a background card
closing mid-turn, api-turns.ts), the notice append (`items||notice`) and the two
stale-turn sweeps (`items=s.items||error`) in api-turns.ts, `agent-sessions.ts`
(13 statements), `queued-user-messages.ts` (7), `memory-settings.ts` (5),
`turn-history-cache.ts` (4), `subagents.ts`, `conversation-recovery.ts`,
`background-command-sessions.ts`, `thread-model.ts`, `agent-session-delta.ts`,
`interruption-events.ts`, `conversation-delivery.ts`, `attempt-loop-store.ts`.
Readers use `agent_session_effective_items(s)`; whole-array writers call
`agent_session_fold_tail(id)` first (or run in the same statement as it).

Expected effect once on: a progress write or checkpoint of a 6,865-item chat
goes from 1.5-7.8 MB of WAL to a few KB; the chat's array is rewritten once
per turn instead of once per write. The rewrites were 98% of the WAL.

## Measurements behind the order of work (2026-11-30, production, read-only)

- Where the writes of the chat transcript come from (WAL in a 7-minute
  window after the progress-window deploy): progress 73% (125 writes, 1.6 MB
  each), checkpoints 23% (7 writes, 10.5 MB each = 629 MB/h), sends 9%, finalizes 4%.
  Checkpoints do not dominate; progress does.
- One chat is 85% of the chat-rewrite volume: the Super agent chat
  (6,958 items, 12.8 MB stored), written every ~10 s while its turn runs (6
  writes a minute), by a Claude run whose every event offered a write. The
  window change cannot slow that (its cadence is already slower than the
  5 s window); only the tail removes the cost per write.
- WAL per new item row, before the window deploy and 10+ minutes after:
  12.9 MB to 4.7 MB (-64%). Per settled turn it moved the other way (111 to
  176 MB) on 16 turns each, a different mix (long Super agent turns); that
  comparison is not usable. A clean comparison needs the tail on for the same chat.

## Enablement plan (nothing below is applied or on)

1. Land the code (flag off, no behaviour change: readers go through
   `session-items-sql.ts`, writers unchanged until the flag). Deploy it.
2. Apply the migration `20261129240000_agent_session_items_tail.sql`
   (additive: two nullable columns, three functions, two triggers; takes a
   brief ACCESS EXCLUSIVE lock for the columns, `lock_timeout` 5 s, no
   rewrite). Reads and writes on every chat behave as before.
3. Move the remaining whole-array writers (`REPLACED_ITEM`, the notice
   append, the two stale-turn sweeps in api-turns.ts, thread-model's items
   update, subagents' compare-and-set, memory-settings and recovery writes) to
   fold first (`agent_session_fold_tail(id)` in the same statement or before
   it), each with a PGlite test. Until then the flag stays off.
4. Flag on for one chat, not the fleet. It needs a per-chat switch (one more
   nullable column, `items_tail_enabled`, read by the writers), because the
   env flag is per deployment. Turn it on for a throwaway chat of the synthetic
   test account, run a turn with tools, a Stop, a queued message and a failed
   turn; compare the chat read through rows, the delta and the effective array;
   check `items_tail` is null after each turn.
5. Super agent chat: nothing to backfill (the rows mirror holds all 6,958
   items). Fold it once (`select agent_session_fold_tail(id)`, a no-op while no
   tail), turn the per-chat switch on between its turns, and watch WAL per
   write (expect 5-8 MB to a few KB) and its rows against its array.
6. Then the rest of the chats in batches of ~50 (oldest idle first), 15
   minutes between batches while watching `db.wait` lines and WAL/s.

**Rollback**, at any step: switch off (env flag or the per-chat column); a
chat with a live tail finishes its turn and finalize folds it (finalize
writes the whole array and clears the tail); `select
agent_session_fold_tail(id)` folds any tail that is left (idle chats). Reads
work on both formats throughout, so no reader needs a rollback. The migration
itself is never rolled back (columns stay null): `alter table ... drop column`
is only for cleanup after weeks of flag off.

## Not done yet

Moving the readers and the whole-array writers listed above, then turning the
flag on chat by chat (a per-chat flag would need one more column).

## Superseded (2026-11-30, night)

The tail column, its flag and the per-chat switch are gone: rows after the
array are the source of truth for appends (docs/transcript-storage.md, "Update
2026-11-30 (night)"). The enablement plan above no longer applies; the
migrations `20261129240000_*` and `20261130010000_*` stay (their columns are
unused) and `20261130090000_*` / `20261130100000_*` add the row functions.
