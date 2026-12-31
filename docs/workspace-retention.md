# Workspace retention

New chat machines may start on EC2 workspace hosts when Freestyle is near its caps: see [Workspace placement](workspace-placement.md) (built, off by default).

## Measurements 2026-11-29: what size a job needs (this repo, 541k lines of TypeScript, 4 vCPU / 16 GiB machine)

| Step | Peak memory | Peak / median cores | Time |
|---|---|---|---|
| Ordinary turn (read, grep, git status, small edit) | under 0.1 GiB | about 0 | under 1 s |
| Install (`pnpm install --frozen-lockfile`, warm store) | 0.6 GiB | 2.6 / 0.1 | 20 s |
| Targeted test run (3 files) | 0.4 GiB | 1.4 / 1.4 | 1.5 s |
| Type-check (`tsc --noEmit`) | 3.0 GiB | 3.5 / 1.3 | 69 s |
| Build (`vite build`, to the unresolved production import) | 2.3 GiB | 2.9 / 2.2 | 10 s of a longer build |
| Full test suite (`vitest run`) | 3.7 GiB | 3.9 / 2.4, 1,301 CPU-s | not finished in 590 s |
| Deploy (build + Alchemy upload) | not measurable off the production overlay | | about 2 min observed |

Disk actually used: 10 to 12 GiB (a sample of two machines and this one; 51 of
53 refused the read, their runtime budget is spent). Reading and small edits fit
a small machine (2 vCPU, 4 GiB); every step above 3 GiB needs 8 GiB, so medium
(4 vCPU, 8 GiB, 16 GiB disk) is the default and large (16 GiB) is for memory
pressure. The full suite is CPU-bound. Freestyle rates: running hour small
$0.132, medium $0.265, large $0.368; paused month (16 GiB disk plus saved
memory) small $1.24, medium $1.49, large $1.98. A copy of a template cannot be
smaller than the template, and Freestyle resizes up in place but never down:
small and medium need the templates rebuilt on a medium base.

## Proposal 2026-11-29: per-user limits (`src/domain/platform-limits.ts`, one file)

Default disk 16 GiB (new machines only: a copy cannot shrink, so existing
32 GiB machines are replaced, not resized; templates must be rebuilt from the
16 GiB base to deliver it). Running machines per user, forks included: a flat 20 for everyone
(updated 2026-12-05: the 4 / 12 / 20 tiers are gone), plus the platform cap
less 4 reserved slots. Saved machines: no per-user quota that shrinks as users
join; a fixed ceiling of 100 per user, and pressure is handled by the global
least recently used eviction (starts at storage 70 percent or 140 saved machines, see "Decision 2026-12-05: early, fast eviction"; the saved pool of 190 is the sizing ceiling).
Over a running limit a chat waits in line (up to 15 minutes), it does not fail. Forks: 4 at once, 8 per turn. Idle pause 60 s (chats), 30 s (forks;
not wired yet). A settled thread's machine goes after 24 h once safe; a fork
right after a complete export; a failed, never-exported fork after 24 h; never a
fork whose export failed. At a limit the chat shows the calm "Starting your
workspace…" status (retried with the start backoff; after 15 minutes it fails
with the same short busy message). Worst-case storage on Hobby: 1 user 1,600
GiB, 2 or more users 3,040 (the pool of 190, held by eviction).

At the provider's running cap a start makes room instead of only waiting
(`src/server/adapters/freestyle/make-room.ts`). It does so on a 429 that
`rateLimitClass` names `running-vm-cap`, and on an account resource limit
(LIMIT_EXCEEDED) that names no limit while the fleet observation (fresh within
30 min) reads at least 36 running: the only such text captured, "Account
resource limit exceeded", was the disk cap, where pausing frees nothing. At
most once per 20 s per
isolate it lists the running workspace VMs, keeps those whose chats have no
running or queued turn (never a canary, template, build or retiring machine),
pauses up to 2 of them, longest idle first, through the thinking pause's guards
(a background command, terminal or desktop viewer keeps a machine running), and
retries the start at once. There is no queue: the step that still finds no room
retries sooner the more it matters (`src/domain/machine-start-priority.ts`): a
watched chat every 3 s doubling to 20 s, an unwatched chat or background work
as before (5 s to 60 s), a writer's fork 10 s to 90 s, each x1.5 for a user
running more than 4; the 15-minute window is unchanged. Any failure to make
room or to learn who waits falls back to the old backoff.

## Decision 2026-12-05: early, fast eviction

Freestyle's hard caps never reset: 200 machines in all, 3,125 GiB of disk (40
running). A load test (10 users x 57 chats in 2.5 minutes) made about 130
machines of 16 GiB and took storage from 20 to 75 percent in two minutes; 100
power users make about 2,000 chats a day. The old trigger (90 percent storage
or 190 saved machines, 2 captures per 5-minute pass, about 576 a day) left no
headroom. Numbers live in `PLATFORM_LIMITS` (`src/domain/platform-limits.ts`):

| Setting | Old | Now |
| --- | --- | --- |
| Start at storage | 90 percent | 70 percent (`lruEvictAtStorageFraction`) |
| Start at saved machines | 190 | 140 (`lruEvictAtSavedMachines`) |
| Clear down to storage | 85 percent | 60 percent (`lruEvictToStorageFraction`) |
| Clear down to saved machines | 180 | 120 (`lruEvictToSavedMachines`) |
| Machines woken to capture per pass | 2 | 10 (`lruEvictCapturesPerRun`) |
| Machines deleted per pass | unlimited | 40 (`lruEvictDeletesPerRun`) |

Safety rules are unchanged: only paused machines (the provider's state must
agree), every chat on the machine settled and not a canary, root chats only, no
template, build or retention machine, and a machine is deleted only when every
chat on it has a checkpoint taken on that same machine
(`CHECKPOINT_ON_THIS_MACHINE`); anything else is captured first, never
deleted. A pass never deletes running work.

Cadence:

- The 5-minute `infrastructure` job (`runStorageRetention`) does the full
  pass: deletes, plus waking up to 10 machines to capture. Captures run in
  waves of 6 (the fleet-wide capture cap, `CHECKPOINT_MAX_ACTIVE_RUNS`), no new
  wave after 6 minutes (`runSessionCheckpointWaves`); the rest is found again
  next pass.
- The minute `fleet-count` job also runs `runStorageEvictionDeleteOnly`: a
  cheap trigger check (the VM and snapshot lists) and, only when storage or the
  saved count is past the threshold, the delete-only part for machines already
  checkpointed. It never wakes a machine.
- A fresh chat's create that Freestyle refuses with 429 LIMIT_EXCEEDED runs
  `evictFreestyleForRoom` (delete-only, at most once per 20 s per isolate) and
  retries the create once on Freestyle before overflowing to EC2. The refusal
  text does not say which cap answered (running 40, total 200 or disk): the
  provider-named running-cap text and the unnamed "Account resource limit
  exceeded" are the only classes we can tell, so any account-limit refusal runs
  the pass; it deletes nothing when under both thresholds.

When a chat's state is checkpointed: there is no capture at the end of a turn
itself. A turn ending sets the chat's `turn_status` to completed or failed and
bumps `updated_at`; the per-minute `checkpoints` job
(`sessionsAwaitingCheckpoint`, up to 2 starts per tick, at most 3 running
fleet-wide) then captures chats whose checkpoint is missing or older than
`updated_at`, so a checkpoint usually lands within a minute or a few of the
turn end (more under a burst). A failed capture, such as `CheckpointTooLarge`,
is logged as "Session checkpoint failed" and backs the session off
(`session_checkpoint_failure`); that machine is then neither deleted nor
retried until the backoff ends.

### What a checkpoint holds, and what it leaves out (2026-12-31)

A checkpoint is one text of at most 20,000,000 characters (`CHECKPOINT_LIMIT`,
about 15 MB of files): it is held in memory, encrypted and stored whole. It has
the chat's commits, its edits of tracked files, then its new files, smallest
first, while they fit.

- **Left out and named** (`leftOut` in the copy: up to 200 names, then a
  count): files that do not fit, changed tracked files over 1 MB when the edits
  alone do not fit, links, nested repositories and unreadable files. Before,
  one of these failed the whole copy, or, when it was several GB, ended the
  export for lack of memory.
- **Left out and not named:** dependency and build folders
  (`REGENERABLE_FOLDERS`), files Git ignores (such as `.env`) and files in the
  home folder. Their hashes are noted, so a restore knows whether the new
  machine has the same ones.
- **Still fails:** commits that are over the limit by themselves, since they
  cannot be split. The failure is logged as `CheckpointTooLarge (commits)`.
- **A partial copy never lets a machine go.** It is saved with
  `executor_id = 'partial:<machine>'`, so every query for a copy "taken on this
  very machine" does not match it, and the machine that holds the left-out
  files stays. Eviction does not wake the machine again for a partial copy that
  is current. An archived chat's machine can still go without any copy
  (`CHAT_WORK_SAFE`).
- **When a machine is gone,** the new one gets a note of what is missing
  (`missing-work.ts`): everything not pushed when there was no copy, or the
  names a partial copy left out. The chat's next turn tells the person and the
  agent, once.
- **Other failures** log the export's exit code, its time and the step it
  reached ("Exit 137 after 31 s at step files").

## Decision 2026-11-26: scheduled storage retention and a creation guard

Freestyle storage (Hobby plan, 3,125 GiB) hit 99.8% on 2026-11-25 and 2026-11-26
after archived chats and test seeds kept their 32 GiB machines. The
`infrastructure` background job (the existing runner path; no Durable Object,
cron-only) now runs `runStorageRetention` (`adapters/freestyle/storage-retention.ts`):

- **Archived chats:** the existing `releaseArchivedMachines` (archive-expiry job)
  deletes the machine once the chat's workspace checkpoint is current.
- **Idle chats (7 days, `IDLE_WORKSPACE_DAYS`):** a machine goes when every chat
  bound to it is not canary, has no running or queued turn, has not changed for 7
  days, the provider shows no network activity for 7 days, and the chat is
  archived or has a current checkpoint taken on that machine. Never template,
  build, retained-recovery or running machines.
- **Stale builds:** the machine of an environment build that failed over a day ago
  and that no workspace uses.
- **Alerts:** owner email at 80%, 90% and 95%, once per level per UTC day
  (`storage-quota` alert). Usage = machine disks + 32 GiB per snapshot (the list
  API has no snapshot size); quota override `YTIMESY_STORAGE_QUOTA_GIB`.
- **Guard:** above 95% a new machine is refused before the hourly create count is
  spent, with a calm "queued" message classified as a provider-quota wait
  (`storage-guard.ts`). A stale (>30 min), missing or unreadable reading never blocks.
- **Hourly cap:** the count is consumed at admission and refunded when the create
  fails (`refundUserAction`, shipped 2026-11-25), so only successful creations count.
- **Not automated:** orphan snapshots. Development and production share one Freestyle
  account, and each database only knows its own snapshots, so one cannot tell an
  orphan from the other's. Do it by hand against both databases.

## Experiment 2026-11-16: pausing while the model thinks (off by default)

`YTIMESY_PAUSE_VM_WHILE_THINKING=true` pauses a turn's VM 10 s
(`THINKING_PAUSE_GRACE_MS`) after its last tool call returned, when nothing
else needs it: no tool or guest operation in flight, no other running turn on
the VM (helpers sharing it included), no background command, no attached
desktop viewer and no open terminal. Any fact that could not be checked keeps
it running. Every guest operation of the turn resumes it first
(`src/server/services/thinking-pause.ts`). This covers API turns, and Claude
Code turns only when `claude` runs on a runner box without box tools: on the
chat's VM `claude` itself runs there, and box tools exec on the VM unseen by
the edge. Logs: `vm.paused_thinking` (`idleMs`), `vm.resumed_for_tool`
(`resumeMs`, `pausedMs`), `vm.pause_thinking_skipped` (`reason`).

## Decision 2026-11-12: the unused window is 30 days

`PRODUCT_AUTO_DELETE_SECONDS` is 30 days (was 90). A paused large VM costs
about $0.004 an hour for its 32 GiB disk and saved memory ($0.000086/GiB-hour),
about $3 a month, so 90 days of an abandoned chat was about $9 and 30 days is
$3. It applies to new VMs and to older ones on their next resume; VMs already
paused keep the 90-day window they were given on 2026-11-11 until they run.
Snapshots already retained still last 90 days (`WORKSPACE_RETENTION_SECONDS`).
The text below describing 90 days is the 2026-11-11 state.

## Decision 2026-11-11: pause and auto-delete replace recycling

Recycling (capture an idle chat VM to a snapshot after an hour, delete the VM,
restore a new VM from the snapshot later) is stopped. Idle chat VMs stay paused
and Freestyle deletes them after 90 days without running
(`PRODUCT_AUTO_DELETE_SECONDS` in `src/server/adapters/freestyle/product-vm.ts`).
Do not bring recycling back to save money: it saves none.

Why, all checked on the live Freestyle account (Hobby plan) on 2026-11-11:

- **Same storage cost.** Freestyle bills a paused VM for its allocated disk
  and saved memory, and a snapshot for its allocated disk and captured memory,
  at the same rate ($0.000086/GiB-hour). Recycling moved the bytes; it did not
  shrink them. It added compute (the capture run, the in-guest digests and a
  verification VM) on every recycle.
- **Same state kept.** Both a pause and a snapshot keep memory and disk. A
  marker written to `/dev/shm` survived a resume and a snapshot boot alike.
- **Pause returns faster.** Resuming the same paused VM was ready in 0.25,
  0.29 and 1.2 s; a new VM from a snapshot of it in 3.9, 1.1 and 0.9 s
  (2 vCPU, 4 GiB, 16 GiB, ready = the guest answers a command). A restore
  also rebinds the chat to a new VM and re-delivers the scrubbed secrets, which
  a resume does not. These are small samples; the big slowness of returning to
  a chat, if any, lives in ytimesy's own resume steps, not the provider.
- **The VM-level window now exists.** This doc's original reason for
  application tracking was the *snapshot* `autoDeleteSeconds`, which counts
  from the last VM created from it. Freestyle SDK 0.2.13 also has a VM-level
  `autoDeleteSeconds`: "Delete the VM once it has gone this many seconds
  without running. Every start resets the clock." A 90-day value was accepted
  on create and on update on this account (no plan cap).
- **VM slots are not the constraint.** 53 of 200 VMs were in use.

What runs now:

- New product VMs are created with the 90-day window. Older ones get it on
  their next resume (`productLifecycleUpdate`, applied in `resumeProductVm`
  and `FreestyleWorkspaceRuntime.resume`), the moment they run, so it never
  lands on a VM that is already long idle.
- The scheduled step is `settleRetainedWorkspaces`: it only expires retained
  snapshots and returns interrupted captures to active. Nothing captures or
  deletes idle VMs any more.
- Chats already recycled still restore from their snapshot
  (`restoreRetainedWorkspace`) until it expires (90 days after capture), so
  `YTIMESY_WORKSPACE_RETENTION` stays `true` for now.

Development and production share one Freestyle account, so the same VMs and
snapshots hold both environments' chats. On 2026-11-11 all 54 existing product
VMs (both environments) were given the 90-day window by a one-off update;
none had any auto-delete before. Retained recovery snapshots then numbered 6
(production) and 15 (development), the last expiring 2027-02-07.

Left to do: once the last retained snapshot expires (no `workspace_retention`
row left in phase `retained`, in either database), turn
`YTIMESY_WORKSPACE_RETENTION` off and delete `recycleWorkspace`, the restore
path, the retention touch in admission and the `workspace_retention` table.

The sections below describe recycling as it was built.

## Original design (2026-10-03)

Development rollout enabled on 2026-10-03; production is unchanged.

## User behavior

- Pause idle workspaces without interrupting active work or interactive access.
- Preserve a private full-disk snapshot before recycling compute. Include ignored
  files and local workspace state, not only Git-tracked files.
- Retain recoverable workspace state for a rolling 90 days of inactivity; actual
  session use and resume renew the window. Reading chat history does not boot a VM.
- Keep conversation records independently of VM or snapshot expiry. Workspace
  expiry must be visible and must not silently erase conversation history.
- Store managed credentials separately. Snapshots containing user-created secrets
  remain private and accessible only through owner-authorized recovery.

## Reuse and safety gates

Use Freestyle's existing snapshot/create APIs and the existing session recovery
flow. Keep encrypted repository checkpoints as an additional recovery layer, not
as proof that the complete disk can be recovered.

Recycling requires all of these conditions:

1. No running turn or interactive workspace access, enforced by a lifecycle fence
   shared with every start/resume path. Rechecking `paused` alone has a race.
2. A materialized snapshot whose returned metadata confirms it is private and
   belongs to the expected source VM.
3. Successful isolated restore verification. A verification copy must deny
   network access so snapshotted background processes cannot repeat external
   effects; dispose of only that verification copy afterward.
4. A durably recorded owner/session/source binding and effective retention window.
   If the provider applies a shorter plan cap, do not promise 90-day recovery.
5. A recovery path that restores this snapshot before falling back to a project
   template and repository-only checkpoint.

If any gate fails, retain the source VM and surface the actionable failure.
Never delete first and attempt to establish recoverability afterward.

## Provider-specific distinction

In the installed Freestyle SDK, `autoDeleteSeconds` is inactivity measured since
a VM was last **created from the snapshot**. Resuming the original VM does not
renew that timer. `ttlSeconds` is an absolute age limit and therefore cannot
implement rolling inactivity. Use application activity tracking and reconcile
provider retention rather than treating either field as the complete policy.

## Verification and rollout status

The development worker now retires enrolled session VMs after an hour of inactivity,
only after verifying a private full-state snapshot in a deny-network copy. Recovery
restores that snapshot with a funded native runtime cap and atomically rebinds the
chat. Shared read-only children recover the parent's binding. Expiry removes only
the verified application-owned recovery artifact, retaining conversation records.
Failed captures back off; interrupted captures are recoverable under the per-VM
fence. Unsupported cases keep the source machine.

The fixed deployment cutover protects every pre-existing machine. Enrollment
requires both retention and compute admission enabled and a valid cutover timestamp.
Never advance the cutover on restart. Templates, workspace desktops, operator VMs
and older sessions are outside automatic retirement; this is not fleet-wide cleanup.

Verification hashes each project root inside the guest with one command (as
root): a sorted manifest of type, mode, owner, group, file size and path plus
every file's sha256, ignored files included, reduced to one digest. It runs on the
source and on the deny-network copy restored from the snapshot, and the two must
match. Bounds: 250,000 entries, 4 GiB of content and 20 seconds per digest.
Symlinks (such as `node_modules/.bin`) are covered by path, owner and target
text from `readlink`, never followed. A symlinked project root is refused,
since its digest would cover only the link. Fifos, sockets and devices fail
closed. A process still writing in the project makes the two digests differ;
that defers (category `mismatch`) and keeps the VM. Every deferral is logged at
info with a short `category`. A 7,990-entry repository (53 MB) hashes in
under a second; the whole recycle takes about 7 seconds. The full-state provider
snapshot captures more than the project roots independently checked.

The source is fenced at its used runtime, so exec is refused there. Recycling
opens a funded 45-second run window to scrub secrets and hash the tree, pauses
the source and re-fences it before the snapshot. Network activity stamped after
the fence is that window's own resume; earlier activity still defers.

The previous check walked the tree with Freestyle's file API, one request per
stat and per read. On a paused VM that API reads the disk image, without writes
still in the guest page cache, and it could not finish a real repository inside
its budget.

Evidence: 50 targeted tests passed across recovery, allowance, fleet-cost and
session-machine suites; typecheck and production build passed. Two disposable live
proofs verified ignored text, binary data and permissions. The application proof
also deleted its own source, funded a replacement from the retained image and
rebound the chat. Its idle clock was simulated; the scheduler was not observed
for an hour. All proof sessions and their known recovery resources were removed.
No pre-existing user VM was deleted. Multi-replica load and genuine-admin browser
verification remain separate gates.

## Primary references

- [Freestyle snapshot lifecycle](https://www.freestyle.sh/docs/vms/base-snapshots)
- [Freestyle VM lifecycle](https://www.freestyle.sh/docs/vms/lifecycle)
- [Freestyle pricing and limits](https://www.freestyle.sh/docs/vms/pricing-and-limits)

Provider behavior was researched on 2026-10-03; recheck effective account limits
at deployment rather than treating documentation as an account-level guarantee.

## Orphan machine sweep

A failed or cancelled turn used to leave a machine nothing pointed to (production load test 2026-12-05: 26 machines, 416 GiB). Two fixes:

- The create path records the machine id in `infrastructure_vm_admission` the moment the machine exists, and deletes the machine if any later step fails (guest never answers, fallback create fails).
- The 5-minute `infrastructure` job has an `orphan-vm-sweep` step, on by default; set `YTIMESY_ORPHAN_VM_SWEEP=off` to stop it. It deletes only product machines (purpose tag `ytimesy-workspace`; proof and retention-verification machines carry other tags) older than 20 minutes that no row owns (8 minutes for a copy whose chat row shows another provider: `machine_provider` not null and not `freestyle`, `provider_ref` not this machine, and no row naming the machine; that copy can never be adopted): no chat, workspace, build or retention row names the machine, no template workspace with an empty machine slot has its slug, no chat with a running/queued turn has its slug, and no chat with no machine recorded was touched in the last 24 hours (it may still adopt the machine by slug; an empty draft's copy is removed by the 10-minute prewarm sweep). A usage-admission row is not an owner (it outlives the chat and machine). Each candidate is re-checked just before its delete; at most 40 go per pass; the log carries counts only. A deleted machine's open usage hold settles through the infrastructure reconcile (a 404 settles it as used).
- Leak paths closed: a copy finished after its chat was deleted is deleted at once (`chatOfSlugIsGone`); a copy made ahead for a chat that placement then put on EC2 is deleted at placement; template/build machines record their id the moment they exist.
- Prewarm race with EC2 placement (measured 2026-12-05: about 40 percent of EC2-placed chats left a 16 GiB Freestyle copy nothing owned). A new chat's Freestyle copy starts at chat creation and takes seconds; the first turn can be placed on EC2 meanwhile. The placement path destroys a copy that already exists, but a copy still being created was missed: when its create finished, the chat existed, so the chat-gone check said keep. The post-create check (`chatOfSlugVerdict`) now also deletes the copy when its chat has `machine_provider` other than `freestyle` and a `provider_ref` that does not name this machine. The create then throws `MachineChatMovedError` (not retried) and `prewarmChatMachine` marks the receipt swept. A database error, a chat still on Freestyle, or a chat whose `provider_ref` names the machine always keeps it; the 20 minute minimum age of the sweep is unchanged. Still in a burst the EC2 workspace is saved on the chat seconds after the copy ends, so that check often said keep (2026-12-05: 91 of 168 machines orphans, storage 63 to 99.8 percent in two minutes). Two further guards: (1) `prewarmChatMachine` skips the copy up front when a read-only prediction says placement would choose EC2 (see docs/workspace-placement.md, Prewarm prediction); it reserves nothing and falls back to prewarming on any missing or stale observation; (2) the orphan sweep deletes up to 40 per pass instead of 10 and waits only 8 minutes for the copy of a chat that shows another provider (20 for every other unowned machine), re-checking right before each delete.
