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

## Not done yet

Nothing of this is implemented: it touches every writer and reader of the
transcript, so it lands in steps with the flag, each with its own tests.
