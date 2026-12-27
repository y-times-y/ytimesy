# ADEMark-style measurements of the packaged desktop app

Measures `packages/desktop` (the packaged, unsigned-or-locally-signed app, not
the dev runner) on the 12 tests of the published ADEMark table
(ademark.dev: "15 ADEs, 12 tests, one Mac"). Results and the comparison are in
`docs/research/ademark-baseline-2026-12-02.md`.

Method follows ademark.dev's methodology page where it is stated (replay server
instead of a model for the speed tests, real keystrokes, process-tree memory).
Where it is not stated, the definitions are ours; the research doc lists each.

## Safety rules built in

- The driver only attaches to an app instance it started itself, on its own
  Chromium debug port (default 19400 and up). It checks with `lsof` that the
  port is listened on by its own child pid and refuses otherwise. It never uses
  ports 9333, 3000 or 3100 (a developer's running dev app).
- The stack uses its own ports (default 8861 web, 8961 device edge) and a
  throwaway Postgres database in the local rehearsal container
  (`ademark_<port>`). No hosted database is touched.
- Tests that spend Claude plan usage (`tokens-claude`, `bare-cli`) refuse to run
  without `--allow-model`. Each sends one "hi" and one short task.
- Every app instance the script starts is killed when the script exits.

- Run unpackaged (`ADEMARK_APP`/`ADEMARK_APP_DIR`), the app starts hidden: no window, no dock icon, never focused (`YTIMESY_DEV_HIDE_WINDOW=1`, set by `lib.ts`, honoured only by a development build). `ADEMARK_SHOW=1` shows it. Batch runs; do not launch many short ones.

## Commands

```bash
# once: production web build and the packaged app
YTIMESY_TARGET=cloudflare pnpm build
(cd packages/desktop && pnpm install --frozen-lockfile && pnpm dist:dir)

# terminal 1: the local stack (web Worker + edge + replay model + seeded data)
node --import tsx scripts/ademark/stack.ts --out /tmp/ademark          # prints READY

# terminal 2: prepare the profile once, then run tests
node --import tsx scripts/ademark/measure.ts --out /tmp/ademark --tests setup
node --import tsx scripts/ademark/measure.ts --out /tmp/ademark \
  --tests cold,relaunch,newthread,firstword,longthread,typing,profile,tokens-replay --runs 7
node --import tsx scripts/ademark/measure.ts --out /tmp/ademark --tests memory --memory-runs 3
node --import tsx scripts/ademark/measure.ts --out /tmp/ademark --tests load       # 5 streaming agents, 3 min

# real model, plan usage (one hello + one short task per route):
node --import tsx scripts/ademark/measure.ts --out /tmp/ademark --tests bare-cli,tokens-claude --allow-model
```

`--runs N` sets runs for the speed tests (default 7), `--memory-runs N` the
number of full memory sessions (default 3, about 3.5 minutes each). Results go
to `<out>/results.json` (median, min, max, p95 and every raw run); the scripted
model's recorded requests go to `<out>/model-requests.jsonl`.

## Tests

| Test | What is timed |
| --- | --- |
| `cold` | process spawn to the first keystroke the composer accepts (and keeps through hydration), app caches (HTTP, code, GPU) deleted first. The OS file cache cannot be purged without sudo: see the research doc. |
| `relaunch` | the same after a normal run and quit, caches warm |
| `newthread` | Shift+Cmd+O (real key event) to a composer that accepts and keeps a keystroke |
| `firstword` | Enter keydown to the first frame showing the replayed answer (local route, scripted model answering at once) |
| `typing` | 60 real keystrokes, 110 ms apart, with the 2,000-message thread open; Event Timing (keydown to next paint) p95 |
| `longthread` | click-equivalent in-app navigation to the 2,000-message thread to an interactive composer; then 60 wheel steps, counting frames over 33 ms |
| `memory` | per run: 5 threads opened, 30 s settle, footprint of the process tree (`footprint`) = at rest; 60 s CPU window = idle CPU; threads 6 to 20 opened, footprint delta / 15 = per thread |
| `load` | 5 local chats streaming 25 deltas/s for 3 minutes: footprint over time; typing lag with a streaming chat visible and with a new-chat composer |
| `profile` | renderer metrics, resource sizes, process list of the idle app |
| `phases` | where cold start goes: spawn to navigation start, server first byte, first paint, first accepted key |
| `variants` | footprint at rest with this computer's local runner on versus off |
| `tokens-replay` | the harness's own first request for "hi" (sizes in characters; the replay server cannot count tokens) |
| `bare-cli`, `tokens-claude` | `claude -p` and the app's Claude Code route through a recording proxy: tokens of "hi" and of one short task, plus `claude --version` start time |

Single-file files: `stack.ts` (stack), `lib.ts` (CDP client, footprint, CPU,
launcher), `measure.ts` (tests), `tokens.ts` (model tests).

`bare-tui.py` (python3, no model, no plan usage) starts the interactive `claude` TUI in a pty three times and prints time to prompt, footprint and idle CPU: the bare CLI reference on the same Mac.

## Never show a window on a working machine

A packaged app ignores every dev hook (`YTIMESY_DEV_HIDE_WINDOW`, the recovery-key
answer file), so it shows its window and, with local storage on, its native
recovery-key box. Run the hidden development build instead (`ADEMARK_APP` =
`packages/desktop/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron`,
`ADEMARK_APP_DIR=packages/desktop`, `YTIMESY_DEV_HIDE_WINDOW=1`,
`YTIMESY_DEV_AUTO_RECOVERY_FILE=<file>` for local-first on). Packaged runs only
with local-first off and only through `packaged-hidden.ts`.

## Budgets: `pnpm check:desktop-perf`

A fast subset of the tests above (cold start, relaunch, new thread, typing lag
with the 2,000-message thread, long thread, memory at rest and idle CPU over
20 s) against a built app, compared with `scripts/ademark/perf-budgets.json`.
It starts its own stack (own ports, throwaway database in the rehearsal
container), prints a table and exits 1 when a metric is over its budget or
missing. About 6 minutes.

```bash
(cd packages/desktop && pnpm build)   # the app's code
YTIMESY_TARGET=cloudflare pnpm build  # the web build the stack serves
pnpm check:desktop-perf               # hidden dev Electron: no window, no focus
pnpm check:desktop-perf --packaged    # the packaged app (pnpm dist:dir first); opens a window
pnpm check:desktop-perf --local-first # stack with local-first on (recovery box answered by the dev hook)
```

Each budget is the value measured on the M2 Pro plus 15 %, rounded up, with the
reason in the file; where the ADEMARK baseline has the same metric its value is
kept next to it. Run it on the machine the budgets were measured on: another
machine, a busy one or a laptop on battery is not comparable. Shared CI runners
are variable, so `.github/workflows/desktop-perf.yml` (daily on main and
workflow_dispatch, never on pull requests, not a required check) waits up to
five minutes for the runner to come to rest (`--settle`), reports the table with
the load, and does not fail unless asked to.

The check refuses to run (exit 3) when the one-minute load average is above 3, and
reports "inconclusive" (exit 3) when it is over budget and the machine became busy
during the run; `--allow-busy` overrides. On a shared Mac with a load average of
5 to 20 every number doubled, which no budget can absorb.

To change a budget after an intended change: run `pnpm check:desktop-perf --update`
on that machine (rewrites `measured` and `budget` as measured + 15 %), edit the
`why` of the metrics that moved, and commit the file with the change that caused
it. Never raise a budget to make a regression pass.

Not covered: Windows and Linux (the harness is macOS only: `footprint`, `ps`),
first word and tokens (they need the stack's edge and a model), memory under
load and per thread (minutes long: run `memory` and `load`).

Diagnostics: `measure.ts --tests idleprobe` (CPU per process over 30 s and a 15 s
renderer profile), `composer-stability.ts` (when the new-chat composer appears and whether it is replaced),
`packaged-hidden.ts` (packaged app via `open -g -j -n`, minimised over CDP).
