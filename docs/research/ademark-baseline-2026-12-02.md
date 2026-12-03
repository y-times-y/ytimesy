# ADEMark baseline for the ytimesy desktop app (2026-12-02)

Our row for the 12 tests of the published ADEMark table ("15 ADEs, 12 tests, one
Mac", ademark.dev, first results 12 Nov 2026), measured on the packaged desktop
app with `scripts/ademark/` (README there has the exact commands), plus where we
would rank and what is behind each number.

## Read this first: how comparable the numbers are

- **Different Mac.** ADEMark: Mac mini M4 16 GB, macOS 27. This run: **MacBook
  M2 Pro 16 GB**, macOS (Darwin 25.5), display 60 Hz not verified. Absolute times
  on the M2 Pro are expected to be somewhat slower than on an M4. As a sanity
  check of the Mac difference, the bare `claude` CLI on this Mac reached its
  prompt in 0.33 s (warm; 0.79 s on the very first launch) and used 0.37 to 0.53
  % CPU idle, close to the published Bare CLI row (0.69 cold, 0.34 relaunch,
  0.37 % idle). So this Mac is not far off the table's Mac for light work.
- **ADEMark's method, from ademark.dev** (fetched 2 Dec): replay server in place
  of the model for the speed tests; a probe keystroke timed to the frame where it
  appears; typing lag is p95 of 60 keystrokes while 5 agents stream; memory with
  5 idle threads, 5 streaming for 3 minutes, and per-thread from 5 to 20; tokens
  from a network capture of all the app's processes, side calls included. The
  page does not give the real-prompt text, run counts for some tests, or the
  idle window. Where it is silent the definitions below are ours.
- **What we could not copy exactly:** (1) *memory purge*: needs `sudo purge`;
  not available here, so "cold" means our own caches deleted (HTTP, code, GPU) but
  the OS file cache warm; (2) *keystroke to pixel*: we use Chromium Event Timing
  (keydown to next paint, 8 ms steps, nothing under 16 ms reported), which stops
  before display scan-out, so it is a lower bound of a photodiode-style probe;
  (3) *server*: ytimesy's page is served by our production web build running
  locally (`wrangler dev --local`, loopback, 0 ms network, local Postgres), so
  every number that includes loading the page has no internet latency in it, and
  the real site adds one round trip (~25 to 150 ms) plus Cloudflare time;
  (4) *the cloud route* (chats in a VM) cannot be measured offline, so
  "First word" and tokens are for the **local route** (chat runs on this
  computer; model replayed by a local server).
- **Plan usage:** 5 small real prompts in total (bare CLI: hello, task, hello with
  the user's own config; app: hello, task).

## Our row (median of the runs; format of the table)

| Cold start s | Relaunch s | New thread ms | First word ms | Typing lag ms | Long thread ms | At rest MB | Idle CPU % | Under load MB | Per thread MB | Hello tokens | Real prompt tokens |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0.66 | 0.64 | 34 | 1784 | 32 | 81 | 460 | 0.45 | 989 | 2.9 | 21.2K | 64.7K |

(First word is the median of 15 successful sends in three batches with a long
tail, see below. Under load is the value at the end of 3 minutes, which was also
the peak. Tokens are the Claude Code route, Opus 5.5, user config left out; our
own harness route is estimated separately below.)

Rank among the published rows (lower is better; ties impossible here; 12 rows
published, Diri and Orca have gaps):

| Test | Ours | Rank | Verdict | Best published | Third best |
| --- | --- | --- | --- | --- | --- |
| Cold start | 0.66 s | 1 of 12 | first | 0.69 (Bare CLI) | 1.80 |
| Relaunch | 0.64 s | 2 of 13 | top third | 0.34 | 0.78 |
| New thread | 34 ms | 1 of 12 | first | 183 | 202 |
| First word | 1784 ms | 13 of 13 | **not in top third** | 220 | 302 |
| Typing lag | 32 ms | 1 of 13 | first | 48 | 51 |
| Long thread | 81 ms | 2 of 13 | top third | 77 | 90 |
| At rest | 460 MB | 3 of 12 | top third | 134 | 951 |
| Idle CPU | 0.45 % | 3 of 13 | top third | 0.18 | 0.55 |
| Under load | 989 MB | 2 of 12 | top third | 969 | 1817 |
| Per thread | 2.9 MB | 2 of 13 | top third | 2.1 | 6.5 |
| Hello tokens | 21.2K | 1 of 13 | first | 22.2K | 29.6K |
| Real prompt tokens | 64.7K | 1 of 13 | first | 73.2K | 82.3K |

Top third = rank 1 to 4 of 13 (or 1 to 4 of 12). **Treat the "first" verdicts as
upper bounds, not wins**: cold start, new thread, long thread and typing lag are
helped by a loopback server and (typing) a method that stops before the display;
the token verdict is mostly the Claude Code CLI's own fixed cost, which every row
that wraps `claude` shares (the Bare CLI row published at 38.2K is higher than
our bare CLI at 20.9K only because of that CLI version and its config).

### Relative to the bare CLI

Raw and relative to Bare CLI. "Bare (this Mac)" is what we measured here; "Bare
(table)" is the published row. Tests the bare CLI cannot be measured on this way
here are marked.

| Test | Ours | Bare (this Mac) | Ours / bare (this Mac) | Bare (table) | Ours / bare (table) |
| --- | --- | --- | --- | --- | --- |
| Cold start | 0.66 s | 0.79 s (first launch to prompt, TUI in a pty) | 0.84 | 0.69 s | 0.96 |
| Relaunch | 0.64 s | 0.33 s (median of the next two) | 1.9 | 0.34 s | 1.9 |
| First word | 1784 ms (replay) | not comparable: 2.3 s first assistant event with the real model, 0.7 to 1.0 s to first output of any kind | n/a | 220 ms | 8.1 |
| Idle CPU | 0.45 % | 0.37 to 0.53 % (1 thread, TUI) | ~1.0 | 0.37 % | 1.2 |
| At rest | 460 MB (5 threads) | ~102 MB (1 idle TUI, 2 processes) | n/a (not 5 threads) | 1013 MB | 0.45 |
| Hello tokens | 21.2K | 20.9K | 1.02 | 38.2K | 0.55 |
| Real prompt tokens | 64.7K | 64.0K | 1.01 | 168.3K | 0.38 |
| New thread, typing, long thread, under load, per thread | n/a | not measured for a TUI on this Mac | n/a | 375 ms, 79 ms, 203 ms, 1905 MB, 15.7 MB | 0.09, 0.41, 0.40, 0.52, 0.18 |

## Definitions (ours where ademark.dev is silent) and raw data

All runs on the packaged app from `pnpm dist:dir` (arm64, Developer ID signed
by the machine's identity, not notarized; Electron 45.4.1), one app open at a
time, window in front, own profile directory, signed in to a local production
build of the web app, 25 seeded short threads and one 2,000-message thread, this
computer paired, local model route "Anthropic key" answered by the replay server.
`--use-mock-keychain` is passed on the command line so no Keychain prompt appears
(cookies and keys are then not OS-protected; small effect on startup).

| Test | Definition | Raw runs |
| --- | --- | --- |
| Cold start | spawn of the app process to the first keystroke the composer accepts and still shows 1.2 s later (survives hydration); app caches deleted first | s: 1.394 (first, truly cold file cache), 0.661, 0.682, 0.636, 0.651, 0.660, 0.655 (n 7, min 0.636, max 1.394) |
| Relaunch | same after one run and a normal quit; caches warm | s: 0.689, 0.624, 0.613, 0.689, 0.657, 0.635, 0.632 |
| New thread | Shift+Cmd+O (real key event) from an open thread to a new-thread composer accepting a kept keystroke | ms: 33.9, 31.2, 27.7, 41.9, 30.6, 41.8, 37.4 |
| First word | Enter keydown in the new-chat composer (local computer, replay model answering instantly) to the first animation frame showing the reply | ms, batch 1: 1736, 2026, 1701, 1784 (3 sends never got a reply in 30 s); batch 2: 1811, 1660, 1669, 1687, 732 (2 never); batch 3: 3069, 10151, 2918, 10160, 882, 10175 (1 never) |
| Typing lag | 60 real CDP keystrokes 110 ms apart; Event Timing keydown-to-paint, p95. Headline: a chat streaming (visible) while 4 more stream | p95 32, median 24, max 32 (visible streaming chat); new-chat composer during streaming: p95 24, max 40; 2,000-message thread open and idle: p95 24 |
| Long thread | in-app navigation to the 2,000-message thread to a composer that accepts a keystroke; then 60 wheel steps, frames over 33 ms counted | ms: 78.5, 85.0, 80.6, 71.0, 79.6, 107.8, 91.7; scroll: 288 frames, 0 over 33 ms, worst 24.5 ms |
| At rest | `footprint` (phys_footprint) summed over the app's process tree after 5 threads opened and 30 s settled | MB: 460, 458, 460 (main 141, GPU 122, network utility 12, renderer 185) |
| Idle CPU | ps CPU time delta of the tree over 60 s, window in front | %: 0.449, 0.399, 0.449 |
| Under load | 5 local chats streaming 25 deltas/s for 180 s; footprint every 15 s | start 305; 552 at 16 s; 650 at 103 s; 904 at 127 s; 989 at 190 s (main 206, GPU 76, utility 11, renderer 696); CPU of the tree 16 to 46 % during the stream |
| Per thread | (footprint with 20 threads visited minus with 5) / 15 | MB: 3.8, 2.9, 0.0 |
| Hello tokens | all tokens (input incl. cache read and creation, plus output) of "hi" through the app's Claude Code route, user config (CLAUDE.md, hooks, MCP, plugins, skills) left out by a wrapper binary set with `YTIMESY_CLAUDE_BIN`, `--effort high` added by the wrapper | 21,197 (1 request: 2 in, 16,287 cache read, 4,860 cache create, 48 out) |
| Real prompt tokens | "The test in this repo fails (npm test). Find the bug in sum.js, fix it, and run the test again to confirm it passes." in a 4-file git repo | 64,742 (3 requests: input incl. cache 21,192 + 21,447 + 21,692, output 125 + 143 + 143) |

Tail on First word: 21 sends were attempted and 15 produced a timing; in 6 sends
the reply did not render in 30 s (the chat was created but the turn was not picked up). In the
last batch the slow sends were 10.15 to 10.17 s, every other send. This needs a
look before claiming any first-word number; it may come from our stand-in for the
edge (an in-process device API over the local database, no Durable Object) and
not from the product, which is why the headline is the pooled median of
successful sends and the row is flagged. The runner's own phases for a normal
send (`turn-timing` log, ms from turn start): lease 5, settings 68, tools 106,
workspace (git worktree) 208, prompt built 537, model request 537, first token
553 of which the replay server took about 16; so about 0.55 s of the 1.7 s is on
this computer before the model, and about 1.1 s is the round trip through the
server and the device queue.

Other measurements (single runs unless stated):

- Cold start phases (5 runs, medians of the 4 warm-ish ones): spawn to page
  navigation start 0.39 to 0.47 s (Electron boot, main process, window), server
  first byte 0.20 to 0.25 s after that (local Worker rendering the page, no
  network), first contentful paint 0.40 to 0.49 s after navigation start, first
  accepted keystroke at 0.72 to 0.77 s from spawn (the keystroke check itself is
  inside that). The first run was 3.0 s with the same procedure (cold OS cache).
- Idle app after load: 4 processes (main, GPU, network utility, 1 renderer); 140
  resources, 296 KB transferred, 4.3 MB decoded of which 3.8 MB JavaScript;
  renderer JS heap 19 MB used of 33 MB; 2,895 DOM nodes.
- One idle thread, fresh launch: 288 to 292 MB (main 144 to 147, GPU 34 to 35,
  network 11 to 12, renderer 96 to 101). With the local runner turned off (this
  computer unpaired): 280 to 283 MB. So the runner's worker thread costs about
  8 MB at rest.
- Bare CLI (`claude`, 2.1.321, Opus 5.5, `--effort high`, user config left out):
  hello 20,859 tokens (1 request), task 64,012 (3 requests); with the user's own
  config: hello 28,604 (tools 12, messages 44 KB of CLAUDE.md and instructions).
  `claude --version` takes 65 to 250 ms. Interactive TUI: prompt after 0.79 s
  (first), 0.33 s, 0.33 s; footprint about 102 MB; idle CPU 0.37 to 0.53 %.

## Token composition of the hello request

Claude Code route (what the app runs: `claude -p` in the chat's worktree):

| Part | Characters | Share of the body |
| --- | --- | --- |
| Tool definitions (11 tools) | 44,097 | 73 % |
| System prompt | 7,265 | 12 % |
| User turn (environment, attribution and project reminders, "hi") | 7,983 | 13 % |
| Other (metadata, thinking, JSON) | ~1 K | 2 % |

About 2.9 bytes of request per token on this request (60,168 bytes, 21,149
input tokens). Inside the tools, `Workflow` alone is 22,310 characters (about 7.7
K tokens), then `Agent` 5,246, `ScheduleWakeup` 4,631, `Bash` 3,404,
`ReportFindings` 2,177, `Read` 1,919, `ToolSearch` 1,440, `ListAgents` 1,151,
`Edit` 964, `Write` 639. The app adds nothing to the tools or the system prompt;
its worktree and git context adds about 330 characters to the first user turn
(compared with the bare CLI), 21,197 against 20,859 tokens. The user's own
CLAUDE.md, hooks, MCP servers, plugins and skills are all inherited by default:
on this machine they added 7.7K tokens to the same "hi" (28.6K vs 20.9K).

Our own harness route (local, API key; here the replay server): the first
request for "hi" is 14,530 bytes: system 4,142 characters, 7 tool definitions
9,681 characters (`agent`, `agent_send`, `request_project_secret`, `ask_user`,
`read_thread`, `message_thread`, `search_tools`), one 440-character repository
instructions block and "hi". At 2.9 to 4 bytes per token that is roughly 3.6K to
5K tokens. Not measured with a real tokenizer (no API key route to spend on); for
a real-task total it would need the number of model calls, which a replay cannot
give. This route would sit far below every published row but it is an
API-key route, not the plan route the table used.

## Gap analysis

Only **First word** is outside the top third. Everything else is top-4 in the
raw table; for those the gaps worth knowing are in the "watch" list after.

### First word: 1.78 s median (best 0.22 s, third 0.30 s); rank 13 of 13

Measured reasons, in order of size (local route; the cloud route could not be
measured offline):

1. **A round trip the CLIs do not have (~1.1 s).** The message goes page to server
   to the device queue, the desktop claims the turn, runs it, streams progress
   back to the server, and the page picks it up. A terminal agent has none of
   this; every other ADE in the table also talks to its CLI over a local pipe.
2. **Preparing the turn on this computer (~0.55 s before the model).** From the
   runner's own timing: git worktree and checkout 208 ms, then 330 ms between
   hook check and prompt built (instructions, tools, memory, secrets, plugins,
   MCP are each resolved per turn: memory 19 ms, secrets 16 ms, plugins 6 ms,
   checkpoint 36 ms plus the prompt itself). The model call is 16 ms with the
   replay server.
3. **Tail: ~10 s sends and sends never picked up (6 of 21).** Possibly our edge
   stand-in; unresolved, see "not measured". If it is real it dominates a user's
   experience of "first word" more than the median does.

### Watch list (top 4, but behind rank 1 or on a margin)

- **At rest 460 MB (rank 3; super.engineering 134, MonoCode 419).** By process:
  main 141, GPU 122, renderer 185, network 12. A fresh launch with one thread is
  290 MB; opening 5 threads adds 170 MB, of which the **GPU process grows from 35
  to 122 MB** (transparent, vibrancy window; layers per visited thread) and the
  renderer from ~100 to 185 MB. The runner's worker costs only 8 MB.
- **Under load 989 MB (rank 2) and still rising at 3 minutes.** The renderer goes
  from ~100 to 696 MB; 5 chats stream 6,000 words each in 3 minutes (a heavy
  stream, 25 deltas/s each), so the growth is the streamed text and its
  re-rendering, and it did not level off. CPU 16 to 46 % of a core during the
  stream. A longer run would very likely pass Zeron (1,817 MB) before long.
- **Relaunch 0.64 s (rank 2; best 0.34 s, Bare CLI).** Per-launch: 0.4 s before the
  page even starts loading (Electron boot and main-process start), then the
  page: all from the server in production.
- **Idle CPU 0.45 % (rank 3; best 0.18 %).** One update check against GitHub
  runs about a minute after launch (a 404 here); timers of the runner (poll
  every 3 s, heartbeat every 20 s, a sweep every 60 s) and the page's own
  polling are the idle floor. Not profiled per source.
- **Long thread 81 ms median (rank 2; Zeron 77).** No frame over 33 ms while
  scrolling.
- **Typing lag p95 32 ms:** the 24 ms floor of Event Timing at 60 Hz (a full
  frame plus handling) is what every keystroke costs here, with or without 5
  streaming agents; the method cannot resolve better than that.

## Ranked optimizations (none implemented in this task)

| # | Change | Expected gain | Risk |
| --- | --- | --- | --- |
| 1 | Cut the Claude Code route's tool list with `--tools`/`--disallowed-tools` (drop `Workflow`, `ScheduleWakeup`, `ReportFindings`; keep Bash, Read, Edit, Write, Agent, ToolSearch): 28.7K of the 44.1K tool characters | about 10K tokens fewer per request (hello 21.2K to about 11K, real task 64.7K to about 35K); also cheaper cache creation | Medium: users lose those tools in app chats; they would be an option, not a default, and the CLI's flags may change between versions |
| 2 | First word on the local route: start the model call as soon as the turn is claimed, and in parallel with workspace prep (worktree 208 ms and prompt build 330 ms are sequential today); push the new turn to the desktop over the socket instead of waiting for a claim, and stream the reply straight to the page | -0.3 to -0.6 s at the runner, up to -1 s on the round trip (to about 0.6 to 0.9 s, still behind the CLIs) | Medium to high: changes the claim and progress path (leases, resume after restart) |
| 3 | Find and fix the 10 s sends and never-claimed turns (reproduce on a real edge) | removes the tail; the median improves only if it is real | Unknown until reproduced |
| 4 | Cap or window streamed output in the renderer (render the tail, keep the rest as text) and drop off-screen thread state | renderer growth under load from ~700 MB to a flat few hundred MB | Low to medium |
| 5 | Release GPU layers of threads that are not visible (no vibrancy or transparency under the content area, or `show` it only on the sidebar) | -50 to -80 MB at rest | Medium: visual (the transparent window is a design choice) |
| 6 | Defer the update check, the runner worker and the tray until after the first keystroke is possible; load `local-runner.cjs` (23 MB, unminified, no minify in build.mjs) only on the first local turn | -0.05 to -0.1 s on cold start, -8 MB at rest, small CPU saving | Low: pairing and quit checks read the runner state |
| 7 | Minify the main and runner bundles (`minify: true`); app.asar is 27 MB, main.cjs 1.7 MB | tens of ms of parse on each launch, smaller download | Low |
| 8 | Server time for the page (200 to 250 ms of the cold start here, locally): cache the shell, or ship the web shell in the app and only fetch data | -0.1 to -0.3 s on cold start and relaunch in production (more with real latency) | High: the app is today the live site by design |

**Done in this task:** nothing in the app. Only measurement code, the README
and this document were added.

## Not measured, and why

- Cold start with the OS file cache purged: `sudo purge` needs a password. The
  first run (1.39 s) is the nearest to cold; the rest are warm-OS.
- The cloud route (chat in a VM): First word and tokens; needs the live service.
- The real hello and task tokens of our own harness route: needs an API key
  route and paid calls; sizes and an estimate only.
- Event Timing is not the table's probe (see above); typing lag under real
  display latency was not measured, and the ADEMark "5 agents streaming" had no
  tool-running agents here (the replay server only streams text), so under-load
  CPU and memory have no tool subprocesses (a real load adds `claude` and tool
  child processes, which the process-tree sum would count).
- Per-process CPU profile of the main process at startup (no `--cpu-prof` in
  the packaged app; phases above are from outside).
- Bare CLI's new thread, typing, long thread, under load, per thread (a TUI has
  no equivalent we could drive the same way here).
- Another A/B on the same Mac as the table's (an M4 mini): not available.

## After first-word work (2026-12-03)

Same Mac (M2 Pro), same packaged app and stand-in stack, replay model,
loopback. Raw runs are in `results.json` (`first_word_ms_final`,
`first_word_ms_rtt80_final`, `first_word_ms_rtt150_final`).

| First word, ms | n | median | p95 | min | max |
| --- | --- | --- | --- | --- | --- |
| Baseline (table above, pooled; 6 of 21 sends never answered) | 15 | 1784 | n/a | 732 | 10175 |
| Same stack, before the change (hop run) | 7 | 10,170 | 10,190 | 10,134 | 10,191 |
| After, loopback | 15 | **389** | 710 | 350 | 710 |
| After, +80 ms simulated round trip | 15 | 1,183 | 1,374 | 1,146 | 1,374 |
| After, +150 ms simulated round trip | 15 | 1,931 | 2,293 | 1,881 | 2,293 |

The best published number (220 ms) is **not reached**: 389 ms median on this
Mac with no network. The floor here is about 275 ms from the moment the turn
starts (hop table below) plus about 100 ms for the send's own request.

### Where the time went (per hop, loopback, medians of 15)

| Hop | ms |
| --- | --- |
| Enter to the send's server request answered | ~75 to 100 (page trace) |
| Send answered to the runner woken (IPC) | < 5 |
| Wake to claim answered | 8 |
| Claim answered to step start | 7 |
| Step start to lease 8, settings 14, tools 29 | 29 |
| Worktree ready | 119 |
| Prompt built = model request sent | 271 |
| First streamed chunk from the model | 274 |
| Turn end (finalize included) | 349 |

Before the change the turn itself was just as fast (completed in 0.4 to 0.9 s
in the database) and the page showed nothing for **10.1 s**.

### Root cause of the 10 s sends and the never-answered sends

Not the claim, queue, wake, dispatcher or the device socket. The runner woke
within 25 ms of the send, claimed in under 10 ms and finished the turn in under
a second. The page learned nothing: what tells an open page about a turn's
progress is the chat Durable Object's relay, and the benchmark's in-process
edge stand-in has none (no DO; the web Worker is another process), so the page
waited for its next read, which came 5 s and 10 s later; the unanswered sends
are the same wait running past the test's 30 s limit. The product has the relay
(the box socket ends in the chat's object), so the 10 s is mostly a property of
the stand-in, but it is also what a missed push looks like to a user, and the
page had no local source of truth. Not verified on a real edge.

### What changed

1. **Local live relay (the big one).** A turn running on this computer hands its
   items to the app's own window as the runner makes them (first at once, then
   at most every 60 ms; checkpoint and finalize at once) over a new bridge event
   (`local.onTurnProgress`: runner worker to main to the app's windows only,
   never the built-in browser). The open chat merges them into its view
   (`src/domain/local-progress.ts`: never rolls back to an older copy; needs the
   turn's first item in the view; the newest event is kept, so one arriving
   before the send's own answer is still shown). The server stays the record and
   its next snapshot replaces what the window shows. 10.1 s to 0.39 s.
2. **Server push to a computer (sends from the web, a phone, another computer).**
   New `POST /box/v1/device/wait`: same device identity, user and
   revoked-device checks as the claim, held up to 20 s, rechecking the device's
   queue every second, answering `queued` or 204. It claims nothing; the
   computer then makes the unchanged claim (per-turn grant, single use, skip
   locked), so exactly-once and the remote-starts checks are untouched. The 3 s
   poll stays as the fallback (every fifth tick while the wait answers, every
   tick if it does not). Not measured end to end (the benchmark's only send is
   from the app itself, which already wakes the runner at once); covered by
   tests. Cost: one DB look per second per connected computer while a wait is
   held (the poll was one per 3 s).
3. Hop timing marks: a `device-hops` line (wake, claim sent and answered, run)
   and `startedAtMs` in `turn-timing`; numbers and the turn id only. The
   first-word test can record the page's network events (`HOPS=1`) and run with
   a simulated round trip (`RTT_MS=80`: Chromium latency on the page plus a
   delay on every edge request).

### What the simulated round trip shows

80 ms of round trip costs about 800 ms and 150 ms costs about 1,540 ms: **about
ten serial round trips to the server remain before the first word**, even with
the local relay. They are the turn's own start-up reads, not the claim: the
send's server calls (about 3), the claim, lease renewal and session read,
project secrets, memory, MCP and plugins, the prompt-hook configuration, and
the model route and reserve calls, each awaited in turn by `runApiTurn` (spans
at +80 ms: renew 90, secrets 94, memory 110, mcp 87, plugins 88, promptHook 187,
then 228 ms before the model request). The requirement that the model start
not wait on the server is therefore **not met**. A computer that builds its own
turn (optimistic start with a client-made turn id) was not attempted: the turn's
messages, settings, route and history are assembled by the server's send path,
and the computer cannot reproduce them without risking a change to what the
model sees. The safe cut is to run those reads concurrently (about seven of the
ten round trips could overlap) and to put what the turn needs in the claim
response. Estimate for production: 390 ms plus about ten times the real round
trip to the nearest edge (about 1.2 s at 80 ms, 1.9 s at 150 ms), plus the real
send request.

### Not done, and why

- Prompt, worktree and model-call overlap, worktree pre-warm, git metadata
  cache (step 3): the loopback cost is 119 ms for the workspace and 150 ms more
  to the prompt, and the bigger prize is the ten round trips; a new chat's first
  request cannot name the worktree path before the worktree exists
  (`earlyReason: no-reported-directory`), so overlapping would change what the
  model sees. Not attempted.
- Claude Code route warm CLI (step 4): not measured or changed; it needs real
  `claude` spawns (plan usage) and a per-chat hot-session design.
- Optimistic local start: see above.
- One run in the first batch after a fresh setup never showed the reply in 30 s
  (1 of 17 on the first build; none of 45 on the final build, which also keeps
  the newest local event for a chat that opens after it arrives). The stand-in's
  server path cannot rescue such a miss.
- A real network, the M4 mini, a real model and the Claude Code route.

## Incident to know about

Early in the work, a port used by the harness (9333) was in fact held by the
developer's running dev Electron window; the driver connected to it, set a test
cookie and navigated it to the local test server for a few minutes. The harness
now refuses to attach to any app instance it did not start itself (checks the
listening pid) and uses its own ports. Nothing in the dev app was killed or
restarted by us; runs that overlapped were redone, and all numbers here are from
runs made after the fix.
