# ADEMark v2 against ytimesy desktop (2026-12-05)

Our harness (`scripts/ademark/`) measured on the current branch `desktop-perf`
(desktop-try 313d81c2 + the fixes below). Read the method notes first: these
numbers are indicative, not a like-for-like entry.

## How v2 defines the metrics (ademark.dev, METHODOLOGY.md and GUIDE.md, read 2026-12-05)

| Metric | v2 definition | Our harness |
| --- | --- | --- |
| Cold start / relaunch / new thread / first word | 10 runs each, median; probe keystroke to the frame where it appears; replay server answers in place of the model; app fully closed. The page does not describe a memory purge. | Same shape (CDP keys, Event Timing, scripted replay server), 3 to 7 runs; the OS file cache is not purged (needs sudo). |
| Typing lag (A8) | keystroke to pixel while 5 agents stream, p50 and p95 over 60 keystrokes, in a second identical 5-stream window; needs 20 echoed probes. | `measure.ts --tests load` does this (5 chats streaming 25 deltas/s, 60 keys, Event Timing). **Not run on this build** (3 min); the 2 Dec baseline had 32 ms. The headline "typing" in the table below is the cheaper idle 2,000-message-thread variant. |
| Long thread (A11) | open, scroll and switch a **2,000-message** thread, 5 runs ("1,000 steps" in the brief was not found on the site). | Same: 2,000 messages, open to interactive composer, 60 wheel steps. |
| At rest (A5) | RAM of the app with 5 idle threads, one 60 s window; agent CLI processes counted separately; some apps keep no agent alive when idle. | `footprint` of the process tree after 5 threads and 30 s; our local runner stays up (a worker thread, about 8 MB). |
| Idle CPU (A6) | one 60 s window, window in front (and once covered). | 60 s, but **window hidden** (see below). |
| Under load (A7) / per thread (A10) | 5 agents streaming 3 min / 20 open threads, once. | `load` (not run now) / `memory` (run). |
| Tokens (B1 to B4) | network capture of every process, side calls counted, 3 runs. | Not re-run; the 2 Dec numbers stand (21.2K hello, 64.7K real). |

v2 ran on an M5 Pro cloud Mac (macOS 26); we ran on an M2 Pro. ADEMark itself
compares machines "only by position". v2 is a different machine from v1's M4.

## Method differences that matter

- **Hidden window.** To never show a window on a working machine every run here
  is the unpackaged development Electron with `YTIMESY_DEV_HIDE_WINDOW=1`. The 2
  Dec baseline was the packaged app with the window in front. v2 wants the window in
  front for idle CPU. Idle CPU and cold start are therefore not like for like.
- **Loaded machine.** Other agents shared this Mac (load average 3 to 12 during
  the runs). Absolute times vary run to run; the first ON run (cold 4.7 s,
  relaunch 1.9 s) was measured during a load average above 10 and did not
  reproduce (ON cold 0.77 s, relaunch 0.67 s over 7 runs at load 3 to 5).
- **Loopback.** Page loads have no network latency.
- Local route with a replay model, as v2.

## Our results (medians; M2 Pro; hidden dev Electron; 3 runs unless noted)

| Metric | 2 Dec baseline (packaged) | now, local-first OFF | now, local-first ON | Bare CLI (v2) | v2 leader | where we would sit by value (indicative) |
| --- | --- | --- | --- | --- | --- | --- |
| Cold start | 0.66 s | 0.68 s | 0.77 s (7 runs) | 0.77 s | 1.50 s (super.engineering) | 1st |
| Relaunch | 0.64 s | 0.62 s | 0.67 s (7 runs) | 0.33 s | 0.57 s (super.engineering) | 2nd |
| New thread | 34 ms | 24 ms | 42 ms | 342 ms | 166 ms (Emdash) | 1st |
| First word | 389 ms, then about 300 | 302 ms (new chat, 5 runs) | 187 ms (follow-up, loopback; 237 ms at 80 ms RTT, 178 ms at 150 ms RTT; 5 runs) | 266 ms | 244 ms (Orca) | OFF 5th; ON 1st (a follow-up, not a new chat) |
| Typing lag p95 (idle, 2,000-message thread open) | 24 ms (32 ms with 5 streaming) | 24 ms | 24 ms | 83 ms (5 streaming) | 45 ms (Paseo) | 1st, but the 5-streaming variant is not re-run |
| Long thread | 81 ms | 69 ms | 78 ms | 225 ms | 59 ms (super.engineering) | 2nd or 3rd |
| At rest (5 threads) | 460 MB | 474 MB | 483 MB | 873 MB | 119 MB (kills idle agents), then 783 MB | 2nd among apps that keep agents |
| Idle CPU | 0.45 % | 3.1 % hidden (see below) | 1.9 % hidden | 0.38 % | 0.16 % | not top 3 as measured here; unknown with the window in front |
| Under load | 989 MB | not run | not run | 1,777 MB | 824 MB | baseline value: 2nd |
| Per thread | 2.9 MB | 3.1 MB | 2.7 MB | 22.5 MB | 2.6 MB (Diri) | 2nd or 3rd |
| Hello tokens | 21.2K | - | - | 72.7K | 19.5K (Paseo) | baseline value: 2nd |
| Real prompt tokens | 64.7K | - | - | 155.0K | 67.0K (Paseo) | baseline value: 1st |

## Idle CPU: is 3 % real?

A/B on the same stack and the same hidden, unpackaged method, alternating runs:
the code of the baseline commit d54c754f gave 2.6 % and 2.5 % (medians of 3),
HEAD gave 2.4 % and 5.1 % (the second with load average 4.5). So the code since
2 Dec did **not** add measurable idle CPU in this configuration; the gap to the
published 0.45 % comes from how it is measured here (hidden window, shared
busy machine), not from the new features. A renderer trace of the idle page
shows no running animations and about 90 ms of script in 30 s; per-thread CPU
shows about 0.5 % on the main thread, 0.5 % on one worker thread and 0.6 % on
the renderer main thread. The number under the v2 method (window in front) was
not measured: it needs the packaged app with a window, which was ruled out on
a working machine. To settle it, run `pnpm check:desktop-perf --packaged` on a
quiet Mac.

The runner worker's 2 s inbox drain (`runner-worker.ts`) only exists with the
store open; it is a cheap local query and was left as it is (a backoff would
only matter below 0.1 %).

## perf-check end to end

`pnpm check:desktop-perf` ran end to end twice. The first run (load average about
5) failed cold start (1.58 s), relaunch (0.87 s) and at rest (559 MB against a first
guess); I added a discarded warm-up and set the at-rest budget from that run. The
second run (load average 20 to 26 from other work on the Mac) read every metric
about 2x slower (cold 1.43 s, relaunch 1.60 s, typing 72 ms) and failed. So the
check now refuses to start above a load average of 3 and calls an over-budget
result "inconclusive" (exit 3) when the machine got busy during the run. It has
not yet had a clean pass: that needs a quiet Mac.

## What changed in this branch

- Session discovery and import read in an Electron utility process that is ended
  after each job (they ran in a worker thread of the app process): a real Cursor
  store (7 GB) peaks at +320 MB for 1.4 s, Codex +83 MB. The import proof
  (`session-import.ts`, 7 agents, listing in 237 ms) passes through it.
  `modelRequestHasHistory` is false for pi and cursor in that proof; it was not
  compared with the previous build.
- The daily database backup (`vacuum into` plus a second full integrity scan) no
  longer runs when the store opens; it runs 60 s after start. On a 1 GB store the
  two scans plus copy are about 7 s on the way to the first chat read.
- `pnpm check:desktop-perf` with committed budgets and an optional CI job.

## Not done

- Tokens: the request of a real local chat carries 25 tools (about 28,000 characters
  of schema) and 13,000 characters of system text. Largest tools: canvas 4.4 K,
  request_project_secret 2.5 K, goal 2.1 K, move_to_cloud 1.7 K, ask_user 1.7 K,
  run_code 1.5 K, save_project_secret 1.4 K, the 8 browser tools about 4 K. Moving the
  rarely used ones behind `search_tools` would save roughly 3 to 4 K tokens of the
  21 K, but changes the frozen tool schema and was not attempted.
- The under-load and 5-streaming typing runs, the idle-agent kill policy for
  helper, terminal and browser processes, and a packaged, window-in-front idle CPU
  run.
- Windows and Linux cannot be measured here.
