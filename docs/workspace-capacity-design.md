# Workspace capacity design: unlimited-feeling machines on a fixed budget

Design, 2026-11-29. Not built. Read-only research plus this document: no
deploys, no production changes, no machines created.

**The goal.** A user never runs into a machine limit: no cap on running or
saved machines, threads or helpers, and no visible queue except in rare
overload. We stay on Freestyle Hobby, which cannot be upgraded: 40 running
machines, 200 saved, 3,125 GB of disk. Total infrastructure stays under about
$1,000 a month at 100 power users. This builds on the
[Infrastructure overview](infrastructure-overview.md) and [Limits](limits.md).

## The answer

| Question | Answer |
|---|---|
| Can all-Freestyle Hobby do it? | **No.** At 100 power users, more than 40 machines want to run at once for about 7-10 hours a day (typical users) and most of the day (users as heavy as today's). Disk runs out at about 97 users even with 2 small saved machines each. |
| Can the suggested hybrid do it (Freestyle first, EC2 for overflow and bulk)? | **It removes the limits, but not within the budget at list prices.** At 100 typical users it costs about $2,600 a month. A Freestyle hour is 4-6 times dearer than a packed EC2 spot hour, so whatever Freestyle carries dominates the bill. |
| What fits the budget | **EC2 first.** Our own EC2 spot hosts run workspaces by default, packed several to a host. Freestyle Hobby stays for project snapshot builds, instant burst while EC2 scales up, and fallback. This is about **$1,000 a month at 100 users if they average about 4 machine-hours a day** (130 a month), and about $1,500 at 8-9 hours a day. |
| Recommendation | Build the machine-provider interface and EC2 workspace hosts. **Milestone 1** (about 4-5 weeks): writers' forks, builds and full test runs on EC2, with work saved through git. That removes the bursty, long-running part from Freestyle first. Then make EC2 the default before the Freestyle credits end (2027-09-15). |

Every cost is an estimate at list prices, from one measured user. The ranges
are wide; section 5 shows them.

## 1. Concurrency: how many machines run at the same moment

### Measured (production, read-only, last 21 days, one power user: the founder)

| Measure | Value |
|---|---|
| Running turns per minute while active | median 1, 75th percentile 2, 95th percentile 4, 99th percentile 6, max 20; mean 1.8 |
| Running machines (founder's own reading, including writer forks) | median 2, 95th percentile 5, max 19 |
| Active time | about 7 hours a day, mostly 18:00-04:00 UTC |
| Machine time | about 12-17 machine-hours a day (Freestyle run time and our compute ledger) |
| Tool calls in 7 days | 13,440, of which 12,000 need the machine (`bash` 9,619, `run_code` 1,205, `read` 983, `edit`/`write` 216) |
| Time from a tool call to the next item in the chat | median 5.7 s, 90th percentile 38.8 s |
| Writers (each a machine fork) | 177 in 30 days, beside 151 chats |

**The duty cycle finding.** Inside a turn, tool calls come every few seconds
(median gap 5.7 s, 90th percentile 39 s). The 60-second idle pause never
fires mid-turn, so a running turn holds its machine for the whole turn. On
Freestyle, "a machine only while a tool runs" therefore saves little: the
machine is billed at its full size while the model thinks. On our own hosts
the same waiting machine uses almost no CPU, so many fit on one host. That is
the main reason EC2 is cheaper per workspace (section 3).

### Modelled: 100 users against the 40-running cap

Method: a simulation of 20 days at minute resolution. Each user follows the
founder's daily activity curve, scaled by intensity: heavy = like the founder,
typical = half, light = a quarter. Activity persists in 10-minute blocks. When
active, each user draws a machine count from the measured turn distribution
plus a writer 60% of the time, which reproduces the founder's 2 / 5 / 19.
Users are in one time zone (same), spread within ±3 hours (continent), or
spread over the whole day (global).

| Users | Who | Spread | Machines running: mean / median / 95th pct / max | Over 40 | Machine-hours per user per day |
|---|---|---|---|---|---|
| 10 | heavy | same | 7 / 4 / 21 / 44 | ~0% of the time | 17 |
| 30 | heavy | same | 21 / 12 / 59 / 99 | 25% (6 h a day) | 17 |
| 30 | typical | same | 11 / 6 / 33 / 68 | 1% (0.3 h a day) | 8.5 |
| 100 | heavy | same / continent / global | 71 / 39-70 / 93-189 / 130-256 | 49% / 58% / 100% | 17 |
| 100 | typical | same / continent / global | 36 / 19-35 / 54-99 / 91-153 | 38% / 41% / 30% (7-10 h a day) | 8.6 |
| 100 | light | same / continent / global | 18 / 10-17 / 31-53 / 63-116 | 15% / 10% / 0.6% | 4.3 |

**Honest range:** 100 power users would exceed 40 running machines for
somewhere between about 10 minutes a day (light users spread around the world)
and all day (users as heavy as today's). The central case, typical users in
one or two time zones, is **7-10 hours a day**, with peaks of 90-150 machines.
Average versus peak differs about 3-5 times, so capacity has to be elastic,
not sized for the average.

What the numbers cannot tell: how heavy real power users will be (we have
one), how writers and Super agent use will grow, and how activity lines up
across users.

## 2. The hybrid design

### Placement

```text
                    ┌───────────────── scheduler (edge Worker + Postgres) ─────────────────┐
 a thread needs a   │ weighted fair share per user · class: foreground > background >      │
 machine ─────────► │ writer > build/test · budget dial: Freestyle share of hours           │
                    └───────┬───────────────────────────┬──────────────────────────┬───────┘
                            ▼                           ▼                          ▼
              EC2 spot workspace hosts       Freestyle Hobby (fast path,     Cold: git branch +
              (default; many per host,       burst, snapshot builds;         project template
              gVisor containers, overlay     ≤ 35 running, ≤ 2,400 GB       (no machine; reopens
              on a shared project image)     kept, LRU)                     in ~20-60 s)
```

- **Hot (running):** placed by policy. With "EC2 first" (recommended), a
  workspace starts on a warm EC2 host. When no warm slot is free, it starts
  on Freestyle at once (1 s resume) while EC2 scales up. The next thread goes
  to EC2. A dial sets how much Freestyle carries, so we can spend the
  Freestyle credits while they last and turn it down later.
- **Always on EC2:** writers' forks, builds and full test runs, long
  background commands, and anything above a user's fair share.
- **Cold (saved):** a thread nobody is using has no machine. Its state is its
  git branch, plus a hidden work-in-progress ref for uncommitted files, plus
  the project template. It reopens on either provider. Freestyle keeps only
  recently used machines (least recently used first out, from 70 percent of
  the disk or 140 machines down to 60 percent and 120; docs/workspace-retention.md), so the user never sees the 200 or 3,125 GB caps. Reopening an
  old thread takes about 20-60 s, shown as "Restoring workspace…".

### The machine-provider interface

Today Freestyle is called directly: 28 files import its SDK and 61 import our
Freestyle adapter. There is no provider abstraction. The interface must cover:

| Capability | Freestyle today | EC2 host |
|---|---|---|
| Create from template (project image, size) | snapshot copy | container from a shared read-only image plus a writable overlay |
| Resume / ensure running | resume from pause, about 1 s | start the container, under 1 s on a warm host |
| Exec: streaming, detached long commands, terminal (PTY) | `vm.exec`, `long-command.ts`, `detached-command.ts` | host agent: signed `/exec`, PTY over WebSocket |
| Files: read, write, list, upload, download | VM file APIs | host agent `/read`, `/write`, tar stream |
| Ports and previews, desktop (VNC) | Freestyle domains, `start-desktop.ts` | per-host Cloudflare Tunnel, routed by workspace id |
| Checkpoint | memory and disk snapshot | git work-in-progress commit pushed to a hidden ref, optional overlay tarball to S3 |
| Fork (writer) | snapshot of a running VM, memory included (`fork-vm.ts`) | copy-on-write copy of the parent's overlay plus the git ref; processes are restarted, not copied |
| Template build | `ProjectEnvironment` snapshot | build the project image on a builder host, push to a registry, cache on hosts |
| Pause, stop, destroy | pause, delete | freeze or stop the container, delete the overlay |
| Network policy (allowed domains) | `vm-network.ts` | per-container egress proxy or firewall rules, same policy |
| Usage metering for the admission ledger | runtime caps | the host reports seconds per workspace |
| Machine tokens (git, memory) and scrubbing | `scrub-agent-secrets.ts` | the same, through the host agent |

**What already exists on EC2.** The turn box program (`box-runner.ts`) claims
turns, holds no secrets, registers every 10 s, and has its turns taken over
45 s after a box dies. It runs in an Alchemy-managed Auto Scaling group. The
Claude runner boxes already expose a signed `/exec`, `/write`, `/read` and
`/health` agent through Cloudflare Tunnels
([Where Claude Code runs](claude-code-placement.md)). That agent is the seed
of the workspace host agent. The box's identity model (instance signature,
per-turn grants) carries over.

**How a workspace moves between providers.** No disk copy. The source commits
work in progress to `refs/ytimesy/wip/<thread>` and pushes it. The target
starts from the same project template, fetches the ref and checks it out,
then reruns the template's warm-up (installs are already in the image). What
moves: every tracked and untracked file that is not ignored. What does not:
running processes, ignored build output, and anything in /tmp. The turn
resumes with "the machine changed; check the workspace first", which the
interruption-proofing path already supports.

## 3. Shapes that fit EC2

- **Many workspaces per host.** Use containers under gVisor (`runsc`), which
  works on any instance type, with an overlay filesystem from a shared project
  image. Firecracker microVMs isolate better, but need bare-metal instances
  (large: 96 vCPU and up) or nested virtualization where AWS offers it. They
  are a later step once density justifies a large host. Plain Docker is not
  enough: the agent runs untrusted code with sudo.
- **Host:** `m7i.4xlarge` class (16 vCPU, 64 GiB), x86, because the chat
  images and the Claude binary are x86. Use a mixed spot fleet across several
  families (m6i, m7i, m6a, m7a, c6i) so one spot shortage does not stop us.
- **Packing:** a waiting workspace uses close to no CPU. Assume about 16
  "2 vCPU / 8 GiB" workspaces or 8 "4 vCPU / 16 GiB" ones per host, with CPU
  overcommitted about 2-4 times and memory about 2 times. This is an
  **assumption to measure first**: a full test run or build uses the real
  cores, so builds get a reserved share.
- **Warm pool and scale to zero:** keep 1 warm host while users are active
  (about $55-110 a month), add hosts at 70% packed, and remove them after
  15 minutes empty. A cold host takes about 1-2 minutes. Freestyle covers
  that gap.
- **Spot interruptions:** AWS gives 2 minutes' notice. The host agent commits
  and pushes the work-in-progress ref for every workspace, which it also does
  every 60 s of activity. The turns resume on another host through the
  existing checkpoints (at most one tool call is redone). Spot interruption
  for these families is usually under 10% a month (an assumption from AWS's
  published advisor; check per family).
- **Egress:** data out of AWS costs $0.09 a GB (previews, desktop streaming,
  pushes). Assume about $0.01 per workspace-hour.

### Cost per workspace-hour and per saved workspace (list prices, us-east-1)

| Shape | Freestyle | EC2 on-demand, one workspace per slice | EC2 spot, one per slice (assumed about 60% off) | EC2 spot, packed (central estimate) |
|---|---|---|---|---|
| 4 vCPU / 16 GiB (today's Large) | $0.368 | $0.202 (a quarter of a $0.806 m7i.4xlarge) | ~$0.08 | **~$0.06** |
| 2 vCPU / 8 GiB | $0.184 | $0.101 | ~$0.04 | **~$0.035** |
| 2 vCPU / 4 GiB (Small) | $0.132 | $0.089 (c7i.large) | ~$0.035 | **~$0.027** |

Packed estimates include about 75% average host use, host disk and egress.
The range is about 0.6-1.6 times, depending on spot prices and how densely
workspaces really pack.

| Saved workspace, per month | Freestyle | EC2 design |
|---|---|---|
| 32 GiB disk kept | $2.01 | not kept |
| 16 GiB disk kept | $1.00 | not kept |
| Cold (git ref plus template; optional 2 GiB overlay in S3) | n/a | about $0.00-0.05 |

## 4. Invisible fairness

- **Fair share, not caps.** Each active user is entitled to an equal share of
  warm capacity, weighted by plan if we ever price tiers. Admission orders
  requests by deficit (who is furthest under their share goes first), so one
  user's burst of 19 machines takes spare capacity only.
- **Overflow before queueing.** A request above the user's share is placed
  somewhere slower or cheaper (EC2 cold host, smaller shape, Freestyle burst)
  instead of waiting. The user sees the same chat; only placement differs.
- **Priority classes.** The thread the person is watching comes first, then
  background threads, then writers, then builds and tests. Lower classes can
  be slowed (packed tighter, given fewer cores) before anything waits.
- **Queues only for seconds.** If every option is full (spot shortage plus
  the Freestyle cap), the thread shows a calm "Getting a machine ready…" and
  starts on its own. The target is p99 under 30 s, from 10-20% warm headroom
  and an on-demand fallback when spot is short. Today's admission queue
  (`claimApiTurn`) and the turn concurrency settings stay as the backstop.
- **Budget without refusals.** A heavy user's cost steers placement toward
  EC2 and smaller shapes. It never turns into a visible limit. The existing
  usage windows remain the only hard stop.

## 5. Cost model

Monthly total for the whole platform (workspaces plus Cloudflare, Supabase and
AWS turn boxes, using the "cost-down plus" figures from the
[Infrastructure overview](infrastructure-overview.md#42-monthly-cost-by-user-count-list-prices-before-credits)).
Workspaces use 2 vCPU / 8 GiB unless stated.

**Central case: typical power users, 260 machine-hours a month (8.6 a day).**

| Users | All-Freestyle Hobby | All-Freestyle Pro | Hybrid, Freestyle first | EC2 first (recommended) |
|---|---|---|---|---|
| 1 | $121 | $571 | $180 | $186 |
| 10 | $558 | $578 | $356 | $283 |
| 30 | $1,595 (over 40 running 1-25% of the time) | $1,595 | $935 | $578 |
| 100 | breaks: over 40 running 7-10 h a day; disk full at about 97 users | $5,303 | $2,593 | **$1,495** |

**At 100 users, by intensity:**

| Machine-hours per user per month | All-Freestyle Pro | Hybrid, Freestyle first | EC2 first |
|---|---|---|---|
| 130 (light, 4.3 a day) | $2,911 | $1,571 | **$1,005** |
| 260 (typical, 8.6 a day) | $5,303 | $2,593 | $1,495 |
| 520 (heavy, like today's founder) | $10,087 | $4,638 | $2,473 |

Notes:

- All-Freestyle Pro is shown for comparison only: we cannot upgrade.
- "Hybrid, Freestyle first" puts interactive threads (about 55% of hours) on
  Freestyle Small, and writers, builds, tests and overflow on EC2.
- **Cash versus list.** Freestyle usage is paid from promotional credits until
  2027-09-15 (and the Hobby fee is sponsored until 2027-03-15). While credits
  last, the Freestyle part of any column costs no cash. At 100 typical users,
  Freestyle first spends about $1,600 a month of credits, so they would last
  about 6 months.
- **The budget holds only below about 4-5 machine-hours per user per day**,
  or with a cheaper rest of the platform (for example, turn runners sharing
  the workspace hosts, about -$50). We cannot honestly promise $1,000 at 100
  users as heavy as today's: that is about $2,500.
- Each extra user costs about $3.5 a month on EC2 first at 100 machine-hours,
  against about $13-18 on Freestyle.

**Engineering effort** (weeks of one engineer working with agents; estimates):

| Option | Effort | What is built |
|---|---|---|
| All-Freestyle Hobby | 0 | nothing; it breaks at about 30 heavy or 100 typical users |
| All-Freestyle Pro | 0 | not allowed (no upgrade) |
| Hybrid, Freestyle first | 8-10 | provider interface (2-3), EC2 host and agent with gVisor (3-4), git checkpoints and moves (1-2), fair-share scheduler (1-2) |
| EC2 first | 11-14 | the hybrid, plus previews and desktop on EC2 (1-2), template builds on EC2 (1), spot fleet hardening and network policy (1-2) |

**Migration order** (biggest relief first):

1. **Git checkpoints and cold workspaces** (1-2 weeks): work-in-progress refs,
   reopen from template plus branch. This removes the saved-machine and disk
   caps, the first thing that breaks today, and is needed by everything else.
2. **Provider interface plus EC2 bulk runner** (about 3 weeks): writers' forks,
   builds and full test runs on EC2 spot. Writers are the bursty, long part of
   the peaks (the 19-machine moments), so this removes most over-40 minutes.
   Steps 1 and 2 together are **milestone 1** (about 4-5 weeks).
3. **Fair-share scheduler with overflow** (1-2 weeks).
4. **Interactive threads on EC2** with previews and desktop (2-3 weeks), then
   turn the dial to EC2 first before 2027-09-15.
5. **Firecracker on bare metal** only if density justifies it.

## Spike results (2026-11-29, one EC2 spot host)

Measured, not modelled. One spot `m6i.4xlarge` (16 vCPU, 62 GiB, us-east-1a,
spot price that day $0.21-0.25 an hour against $0.77 on demand) ran the
workspace host agent under gVisor (`runsc`) and `infra/workspace-host/bench.mjs`
with 16 workspaces. Each workspace was a real repository (Express), with its
dependencies installed and a Node dev server left running. The host was
deleted afterwards.

| Measurement | Result |
|---|---|
| Workspaces created / failed | 16 / 0 |
| Create from git (median / 95th percentile) | 1.9 s / 2.2 s |
| Dependency install (median) | 14 s |
| Memory at rest per workspace, dev server running | **93 MiB** (1.5 GiB for 16) |
| Host CPU idle with all 16 at rest | 99.5% |
| A command on an idle workspace | 80 ms |
| Resume a paused workspace | **32 ms** (dev server still answering) |
| A command on a paused workspace (auto-resume) | 96 ms |
| 8 full test runs at once against 1 | 1.6x slower wall time |
| Fork with dependencies | 5.3 s |
| Checkpoint to a hidden git ref | 1.1 s |
| Base image build, once per host | 50 s |

What it means:

- The packing assumption of section 3 (about 16 "2 vCPU / 8 GiB" workspaces
  per host) is conservative for small projects: at rest they hold about
  0.1 GiB each, so memory is not the limit until builds and tests run. Real
  projects with large dev servers (Next.js, Vite with big graphs) hold several
  hundred MiB to 1-2 GiB; measure those before raising the packing number.
- Resume on the same host (32 ms) is faster than Freestyle's ~1 s. Resume
  after a host change still goes through the git checkpoint (section 2).
- Not measured: a spot interruption, cross-host resume, large repositories,
  egress for previews and desktop.

## Freestyle against EC2, same workload (measured 2026-11-29)

One script ran the same steps on a real Freestyle VM (`ubuntu-sm`, 2 vCPU /
4 GiB) and on a workspace on one EC2 spot host (`m6i.4xlarge`, gVisor,
workspace limited to 2 vCPU / 4 GiB), driven from the same client. In-machine
times come from the machine's own clock. Both machines were deleted.

| Step | Freestyle | EC2 (gVisor) |
|---|---|---|
| Create to first command | 0.90 s | **0.54-0.68 s** |
| `git clone --depth 1` (Express) | 0.64 s | **0.26 s** |
| `npm install` | 16.2 s | **11.0-11.7 s** |
| `npm test` (twice) | 3.4 / 3.3 s | **3.1 / 3.1 s** |
| Pause | 0.37 s | **0.16-0.25 s** |
| Resume to first command | 0.55 s | **0.20-0.24 s** |
| Fork with dependencies, to first command | 21.4 s | **2.6 s** (but `/tmp` is not carried: below) |
| Command round trip from the test client | **34 ms** | 121 ms direct, 159 ms through a quick tunnel |

The round trip is geography, not the host. The test client is itself a
Freestyle machine: it connects to Freestyle in 7-9 ms and to AWS us-east-1 in
68-73 ms. Freestyle runs next to AWS us-west-1 (10 ms from the client). The
host's own cost per command is starting `docker exec` under gVisor: 27-41 ms.

What decides production is the distance from the chat's Durable Object to the
machine. In the last 7 days production Durable Objects ran in ORD, IAD, ATL,
EWR and MIA (Cloudflare analytics), so central and eastern US. From the EC2
host, Cloudflare's edge is 3-18 ms away and Freestyle's API 68 ms. Estimated
per tool call: Freestyle about 75-95 ms (60-70 ms network plus about 25 ms),
EC2 in us-east-1 about 40-60 ms (5-20 ms network plus 27-41 ms `docker exec`).
This is an estimate from measured parts, not an end-to-end edge measurement:
that needs the host tunnels (being built).

To close the remaining gaps before EC2 takes users:

- a long-lived shell per workspace instead of a `docker exec` per command
  (removes most of the 27-41 ms);
- the fork copies `/tmp` explicitly (gVisor mounts `/tmp` as tmpfs, so a
  committed image lacks it; `/workspace`, where the repository lives, forks
  correctly);
- hosts in the region nearest the Durable Objects (us-east-1 today), and the
  measurement repeated from the edge once tunnels exist.

## What is built (branch `ytimesy/workspace-overflow`, nothing deployed)

All of it is off by default; with the flags unset, behaviour is today's.

| Part | Where | State |
|---|---|---|
| Placement rule: Freestyle until 36 of 40 running or the disk guard trips, then EC2; EC2 daily budget $10 | `src/domain/workspace-placement.ts` | built, tested |
| Placement at machine start (a new chat's machine starts on EC2 with its repository checked out) | `src/server/services/workspace-placement.ts`, `docs/workspace-placement.md` | built, tested with a fake host |
| Machine-provider seam (`agent_session.machine_provider`, dispatcher, EC2 client) | `src/server/services/provider-workspace-machines.ts`, `src/server/adapters/ec2-workspace/` | built, tested against the real host program in-process |
| Workspace host agent (gVisor containers, signed requests, checkpoint, fork, spot notice) | `infra/workspace-host/` | built, run on a real EC2 spot host |
| Host fleet, its own AWS stack (spot, 0-10 hosts, own role) | `infra/alchemy/aws-hosts.run.ts` | deployed 2026-11-29 at 0 hosts (placeholder bundle URL and key) |
| Freestyle: pause at turn end, evict least recently used near the caps, make room at 40, priority for watched chats | `thinking-pause.ts`, `storage-retention.ts`, `make-room.ts`, `machine-start-priority.ts` | built, tested; not run live |

Built since the first version of this table (all on the branch, tested, not
deployed): host enrollment with the instance identity (its own role, audience
and routes, never a turn box's), the host program download, a slot table and
host discovery from it, Cloudflare Tunnel resources per slot (off by default),
terminal, previews and desktop on EC2 (host protocol v1.1: signed PTY and HTTP
proxy WebSockets, tested against real Docker: PTY, both proxy paths and the
desktop), one checkout per workspace (`/workspace`, cloned once), and `/tmp`
carried into forks.

Before production (in order):

1. **Fence tunnel slot reuse.** Releasing a slot in the database does not
   rotate its Cloudflare connector token or disconnect the old connector, so a
   former host could stay attached to a reassigned hostname. Rotate the slot's
   tunnel secret (or delete and recreate the tunnel) when a slot is reassigned.
   Keep `YTIMESY_WORKSPACE_HOST_TUNNELS` off until this exists.
2. Publish the host bundle (`scripts/publish-workspace-host.ts`), give the
   edge the tunnel read token, and replace the placeholder user data in the
   host launch template (the `aws-hosts` deploy).
3. Measure a tool call end to end through the tunnel, from the edge, against
   Freestyle (the estimate above is built from measured parts).
4. Switch EC2 on for one user (`YTIMESY_EC2_WORKSPACES` and
   `YTIMESY_EC2_WORKSPACE_USERS`), watch the placement log lines and the $10 a
   day budget, then widen.

Known gaps: projects with several repositories still clone the extra
repositories into the home directory on EC2; the background setup install
looks under the home directory; a per-workspace long-lived shell (removing
most of the 27-41 ms of `docker exec` per command) is not built.

## 6. Risks and what we lose

| Risk or loss | What it means | Mitigation |
|---|---|---|
| We run the machines | patching, abuse, on-call, a container escape reaching neighbours | gVisor, one project's workspaces per host where possible, no secrets on hosts (as on the turn boxes) |
| Forks lose memory | an EC2 writer fork restarts dev servers instead of inheriting them | a template warm-up script; forks happen at turn start |
| Slower reopen of old threads | 20-60 s instead of 1 s | keep recent ones hot; restore in the background when a chat opens |
| Spot shortage | hosts unavailable at a peak | several instance families, on-demand fallback, Freestyle burst |
| Packing assumption wrong | if workspaces use more CPU or memory, fewer fit and EC2 cost rises up to about 1.6 times | measure on milestone 1 before moving interactive threads |
| Egress costs | desktop streaming and previews leave AWS at $0.09 a GB | compress, stream only while visible, keep previews on Cloudflare |
| AWS account vCPU quota | not readable with our key; a peak of about 150 workspaces needs about 10-20 hosts | ask AWS for a quota raise before rollout |
| Two code paths | every workspace feature must work on both providers | one interface with shared tests that run on both |
| Single region | everything is in us-east | unchanged from today |

**Uncertainty.** The concurrency model rests on one user. The EC2 prices are
list on-demand, with spot discounts assumed (about 60%). Packing density is
unmeasured. The effort figures are estimates. Measure on milestone 1: real
packing, spot interruptions, reopen time, and the share of hours that is
writers, builds and tests.

Sources: production Postgres (read-only: `api_turn`, `agent_session_item`,
`agent_session`), the Freestyle VM list, our compute ledger, Freestyle and
AWS list prices (2026-11), and the simulation described in section 1.
