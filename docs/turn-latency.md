# Turn latency: what was measured, what changed, how to measure again

Written 2026-11-08 after a p90 review of production turns. Everything here
comes from the edge executor's `turn-timing` log lines (Cloudflare Workers
observability, field `ytimesy: "turn-timing"`, with `phases` in ms from the
turn's start) and from the production database. Server side only: browser
network time and the reveal animation are not in these numbers.

## Baseline (Nov 5-8, about 1,200 recorded turns)

| Route | n | first word p50 | p90 | p99 |
| --- | --- | --- | --- | --- |
| Claude Agent (runs Claude Code on the chat's VM) | 46 | 13.3 s | 29.1 s | 229.6 s |
| Codex subscription | 318 | 8.6 s | 12.5 s | 31.2 s |
| API key | 362 | 5.6 s | 10.8 s | 27.2 s |

Machine setup (`checkoutReady`): p50 5.2 s, p90 16 s. 10 of 1,138 turns with a
first word took over 30 s; 7 of those spent over 10 s on machine setup.

## Findings

- **Claude route startup was round trips.** Before the runner started it sent
  about 12 sequential commands to the VM (home, state, SDK check, session
  probe, mkdir, six file writes, launch), each a second or more. The healthy
  gap from checkout ready to first word was 8-15 s.
- **Every progress write carries the whole chat.** `publishApiTurnProgress`
  rewrites `items` on two rows, and the relay reads the session back. A long
  chat is 0.5-1 MB. Shortening the window from 1,500 ms to 250 ms (done for
  smoother streaming) multiplied that cost by six for big chats.
- **Slow turns cluster on single machines.** Chat `abf4a253` spent 16 s
  binding, 57 s on checkout and 119 s on the memory clone in one turn
  (healthy: 1 s, 1.5 s, 3 s) while another chat on another VM stayed at about
  2.5 s for 15 turns in a row, same code and deploy. The cause on that VM is
  not known: no provider credentials exist on the dev machine to look at it.
- **Exit 124 is not always a timeout.** The Freestyle adapter reports 124
  whenever the provider returns no exit status, so "124 with empty stderr" can
  be a stopped guest or a dropped answer, not an expired budget.
- **`egress:vpc` (about 2 s p50 on Codex turns) is the model's time to first
  response header**, not overhead to remove.

## What changed

| Change | Where |
| --- | --- |
| Claude start: state read in one command, SDK check + session restore + grant in parallel, all input files and the launch in one command (3 round trips). Test pins the count. | `src/server/services/claude-code-runner.ts` |
| A poll the machine does not answer is read again (4 in a row, then the turn fails). | same |
| Token lookup and tool definitions overlap the workspace wait. | `src/server/services/claude-code-turn.ts` |
| Path note write and branch read run in parallel for a reused checkout. | `src/server/services/project-workspace.ts` |
| Progress window grows with snapshot size (250 ms small, up to 1,500 ms), measured from the last write's bytes. | `turn-progress-writer.ts`, `adapters/api-turns.ts`, `jobs/api-turn.ts` |
| Smooth reveal spreads each burst over the snapshot cadence it sees, so slower snapshots still flow. | `src/domain/smooth-reveal.ts`, `features/sessions/smooth-text.ts` |
| `git status` of a checkout is retried with 30/60/120 s budgets when it times out; each failed attempt is logged with budget and elapsed time. | `adapters/github/git-proxy-transfer.ts` |
| Machine commands with no exit status are logged (vm, budget, elapsed, stderr tail). A checkout slower than 20 s logs the machine's load, memory, disk and busiest processes. | `adapters/freestyle/workspace-machines.ts`, `services/api-turn-workspace.ts` |

## Not done, on purpose

- **Moving a chat to a fresh machine when its machine is slow.** The cause of a
  slow machine is unproven, and replacing one can lose uncommitted work. The
  two logs above exist to settle the cause first.
- **Delta progress writes** (send only the new text, not the whole chat). The
  real fix for the payload cost; a larger change to the delivery path.

## Measure again

1. Pull `turn-timing` events (Cloudflare Workers observability API, dataset
   `cloudflare-workers`, filter `ytimesy = turn-timing`) for a window after a
   deploy; take `phases.firstToken` and `phases.checkoutReady`.
2. Group by route with `api_turn.connection_revision` (`claude-code:v1`,
   `codex-subscription:v1`, otherwise an API key).
3. Compare p50/p90/p99 with the table above. Separate benchmark traffic from
   real chats before drawing conclusions, and do not compare windows with fewer
   than about 50 turns.
4. Search the logs for `Slow workspace preparation.` and `Machine command
   returned no exit status.` to see why a machine was slow.

## Box path review (2026-11-28)

Claude Agent turns now run on the AWS turn boxes; their `turn-timing` lines
are in CloudWatch (`/ytimesy/box`, us-east-1), not Cloudflare, and carry no
`queuedMs` (join `api_turn.created_at`). Week to 2026-11-28, 438 user turns:

| Stage (box, first step) | p50 | p95 |
| --- | --- | --- |
| send to first token | 26.8 s | 93.8 s |
| box pickup (`turn.box_claim_wait`) | 1.9 s | 7.6 s |
| step start to `checkoutReady` | 16.5 s | 147 s |
| `checkoutReady` to `firstToken` (Claude Code start) | ~8.8 s | |

The same preparation on the Durable Object path reaches `checkoutReady` at
5.5 s: on a box every lease check, setting and workspace step is an edge
round trip. Changed: the first `vm/ensure` checks the lease, box and Stop
together and mints the box identity once the VM runs (modelled with
production per-call medians: 3.5 s to 2.3 s); the box asks for the workspace
once the chat is read, not after its settings (box p50 1.4 s, p95 4.1 s
earlier); a port call checks the box beside the lease; a Claude launch's
runner check goes beside the SDK check; a failed or stopped turn releases
the chat's lock before it is settled (a box's later release was refused and
the next turn waited ~5.5 s to take over, 76 times that week).

### PR #62 follow-up: what the saved captures prove

- **Workspace:** in the saved CloudWatch capture, 694 first-step Claude
  records reached `checkoutReady`: p50 16.5 s, p95 147.1 s. The edge capture
  had 299 marked turns: p50 5.27 s, p95 94.22 s. The cohorts aren't matched.
  The box marker includes more than VM wake and Git checkout: it also waits
  for the scoped checkout note and turn setup (including the code recovery
  point). No `box-vm-ensure` lines were present in the saved exports, so the
  gap cannot be assigned to VM resume, Git, or box-to-edge checks and transit.
  The 3.5 s → 2.3 s is a model, not a shipped result. The 1.4 s is an earlier
  opportunity to start preparation, not an observed first-token improvement.
- **Claude:** on the 676 box records with both markers, subtracting within
  each record gives 5.68 s p50 / 17.33 s p95 from checkout to first text.
  The table's ~8.8 s subtracts separate medians, not a paired interval.
  A standalone SDK startup probe is not the product path: it doesn't measure
  remote session restore, box tools, or edge delivery. No savings are
  assigned to the overlapped check without a matched capture.
- **Lock:** the 150 first-step runner rows represent 69 distinct incoming
  turns (deduplicated wait p50 5.96 s). The room export has 76 distinct
  replacements; only 15 incoming IDs match the first-step export. The room
  counts actual previous-holder replacements, while the runner can count a
  successful takeover even when it replaces no holder. The historical
  predecessor analysis attributed the 76 to failed/stopped box turns; it
  doesn't establish 76 production waits saved. The edge admits release for
  the running lease, including after Stop, but refuses it after settlement.
  The local failure-order regression fails against the old code and passes
  with `2ae9abd8`; the route tests cover both failed and stopped settlement.

On a future approved rollout, correlate `box-vm-ensure` phases on the edge
with `box-workspace-checkout-note` on the box and the per-step workspace and
turn spans. On the edge, `workspaceBound` to `running` isolates waiting for
the VM to run, and `running` to `checkoutPrepared` includes Git work and the
concurrent guest metadata guard. `baselinesSet` marks the remaining baseline
work. `prepared` and `granted` may cover overlapping work; don't add their
durations. For Claude correlate
`claude:session-*`, `claude:box-tools-prepare`, and the launch/settings spans
with the first observed SDK and assistant events. The observation marks
include stream delivery: they are not subprocess spawn, successful MCP
handshake, or provider wire timings. Compare fresh versus resumed turns and
warm versus paused VMs before skipping more work. The instrumentation was
verified locally; this PR follow-up did not deploy it.
