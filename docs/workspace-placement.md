# Workspace placement

## Placement (built, off by default)

A chat that has no machine yet starts on Freestyle while Freestyle has room.
When Freestyle is near its limits, it starts on an EC2 workspace host instead,
so the user's chat starts rather than waiting in a queue. This is off unless
the flags below are set; when off, nothing changes.

**Where:** `bindAgentSessionMachine` (`src/server/services/agent-session-machine.ts`)
asks `placeNewMachine` before the Freestyle copy. Only the turn path
(`api-turn-workspace.ts`) passes it. Placement is asked only for a root chat
with no `provider_ref`, no fork-source snapshot, and the project's internet set
to `full` (an EC2 container has only open internet). The decision is in
`src/server/services/workspace-placement.ts`. The live reads and wiring are in
`src/server/adapters/ec2-workspace/placement-live.ts`. The rule itself is
`placeWorkspace` in `src/domain/workspace-placement.ts`.

**Inputs**

- The fleet observation (`infrastructure_fleet_observation`): Freestyle
  machines running, storage fraction, and each user's running machines. A
  reading older than 30 minutes counts as unknown.
- The user's decision from `runningDecision` (`platform-limits.ts`). The
  admission guard applies the same function (`userRunningDecision` in
  `storage-guard.ts`).
- The user's running total on both providers: their Freestyle machines from the
  observation, plus their EC2 chats with a running turn.
- EC2 state:
  - the flags;
  - host health: some host reports `freeSlots > 0`. The client caches health
    for 10 s, so the answer is at most that old;
  - today's spend, from the ledger described below.

**Rule** (`placeWorkspace`)

1. If the user has 40 or more machines on both providers together, the chat
   queues.
2. Otherwise it overflows to EC2 when any of these holds:
   - Freestyle storage is full (95 percent, as observed);
   - the user is at their Freestyle running limit;
   - 36 or more Freestyle machines are running;
   - Freestyle holds 150 or more machines in total, running plus paused
     (`PLATFORM_LIMITS.machineOverflowFrom`; the cap is 200);
   - estimated Freestyle storage is 70 percent or more
     (`PLATFORM_LIMITS.storageOverflowFraction`; the cap is 3,125 GiB).
3. It goes to EC2 only if EC2 is enabled, the user is allowed, a host is
   healthy, and less than $10 has been spent today. Otherwise it behaves as
   before: Freestyle serves a running, total-machine or 70 percent overflow
   (reason `ec2-unavailable`), and 95 percent storage or user limits queue.

**Capacity overflow.** A burst of 10 users made about 120 machines of 16 GiB
and took storage from 20 to 75 percent in 2 minutes; eviction needs a saved
checkpoint first, so it cannot keep up. Placement therefore overflows early
and counts its own placements:

- The total machine count (`totalCount`) is written by the minute
  `fleet-count` job with a one-machine list, next to the running count. The
  full 5 minute observation has `vmCount` and `storageFraction`.
- The estimate (`estimateFreestyleLoad`) is the observed storage fraction
  plus 16 GiB (`defaultDiskMib`) for each machine made since that
  observation (the minute total over the full observation's `vmCount`) and
  for each Freestyle placement reserved since the minute count
  (`freestyle_placement_reservation`). The total adds the reserved count.
  So 60 placements in one minute cannot all see storage ok: with storage at
  60 percent, the 21st goes to EC2.
- Only the 95 percent refusal uses the observed fraction, never the
  estimate, so an estimate never queues a user.
- Logged reasons: `freestyle-storage-high` and `freestyle-machines`.

Every user is held back from 36 platform machines (cap 40 less a reserve of
4) and at 20 of their own, so at the soft cap the logged reason is usually
`user-burst`.

**Outcomes**

- **EC2:** the service creates the workspace through the EC2 client with a
  checkout:
  - `https://github.com/<owner>/<repo>.git`;
  - the chat's clone branch from `loadTenantProjectCheckout`;
  - a read-only, single-repository installation token (about an hour), used
    only for the clone; the host never writes it to disk.

  Then `provider_ref` and `machine_provider='ec2'` are saved together on the
  chat. Freestyle admission (its guards and hourly create count) is not run.
  Writer forks inherit the provider.

  The repository is cloned once, by the host, into `/workspace`, as the
  `agent` user. The host sets the bot as its git identity, adds
  `safe.directory` and records `refs/ytimesy/base`. The turn then works in
  `/workspace`: `ensureProjectCheckout` (given the chat's
  `machine_provider`) reuses that checkout and never clones into
  `$HOME/<repo>`. It names the signed-in user, installs the managed hooks,
  starts the chat's own branch from the host's branch, and writes
  `/tmp/ytimesy-project-cwd`. turn-commit reads that file. The agent step's
  machine git setup gives the agent's `~/.gitconfig` the git proxy grant, as
  on Freestyle. An EC2 workspace without that checkout fails the turn rather
  than cloning a second copy. Additional repositories are still cloned into
  `$HOME/<repo>`.
- **Queue:** the guards' own message: `STORAGE_FULL_MESSAGE` for storage,
  `WORKSPACES_BUSY_MESSAGE` otherwise.
- **Freestyle:** today's copy, with today's guards.

Each decision logs one JSON line:
`{"event":"machine.placement","session":…,"provider":…,"reason":…}`.

**Bookkeeping never blocks**

- A failed read counts as unknown:
  - fleet or storage → no overflow reason;
  - EC2 running count → 0;
  - health → not healthy;
  - spend → over budget.
- A checkout or create that fails before anything is saved falls back to
  Freestyle, where the guards still apply.
- With EC2 off, nothing is read and the guards decide exactly as before.

**Flags**

| Setting | Meaning |
| --- | --- |
| `YTIMESY_EC2_WORKSPACES` | `1`/`true` turns placement on |
| `YTIMESY_EC2_WORKSPACE_USERS` | comma-separated user ids, or `*` |
| `YTIMESY_EC2_WORKSPACE_HOSTS` | host base URLs; without hosts and a key nothing is wired |
| `YTIMESY_WORKSPACE_HOST_SIGNING_KEY` | Ed25519 key that signs host requests |
| `YTIMESY_EC2_HOST_HOURLY_USD` | host price per hour for the ledger (default 0.32) |
| `YTIMESY_EC2_SLOTS_PER_HOST` | workspaces per host for the ledger (default 16) |

**Approximate: the EC2 spend ledger.** There is no per-workspace meter yet.
Today's (UTC) slot-hours are summed over all EC2 chats. Each chat counts from
its `created_at` (or midnight) to its `updated_at`, and the sum is priced at
host price ÷ slots. This undercounts a workspace that runs long after its
chat's last write, and overcounts one that was paused early.

**Not built**

- Moves across providers. An existing chat keeps its provider. A Freestyle
  chat whose VM was evicted restores on Freestyle.
- Preview, terminal, desktop, capabilities and snapshots on EC2. These are
  refused with `MachineOperationUnavailable`. The desktop path never places.
- Host enrollment, tunnels and network isolation for production hosts.
- A real spend meter.
- A multi-repository project on EC2: turn-commit looks for an additional
  repository next to the primary one (`/<repo>`). The turn clones it into
  `$HOME/<repo>` instead.
- A new chat's early first request guesses `/home/ubuntu/<repo>` before
  placement is known. On EC2, the turn corrects the guess to `/workspace`,
  as it does for any moved path.
- Removing an EC2 workspace whose save to the chat failed and whose retry then
  placed the chat on Freestyle.

## Owner trial: prefer EC2 (`YTIMESY_EC2_PREFER_USERS`)

For a controlled trial the placement can prefer EC2 for named users: their
**new** workspaces start on EC2 whenever it can take them (enabled, the user
allowed, a healthy host with a free slot, under the $10 a day budget), not only
when Freestyle is full. The reason logged is `owner-trial`. If EC2 cannot take
it, the user's workspace starts on Freestyle as for everyone, so the trial
never blocks work. The list takes explicit user ids only (`*` is ignored), and
an id counts only when it is also in `YTIMESY_EC2_WORKSPACE_USERS`. Chats that
already have a machine stay where they are until they end. Back to Freestyle in
one step: unset `YTIMESY_EC2_PREFER_USERS` (or `YTIMESY_EC2_WORKSPACES`).

## Prewarm prediction (skip the Freestyle copy when EC2 will take the chat)

A new chat's machine copy starts at chat creation, seconds before the first turn is placed. In a burst the first turn went to EC2 while the copy was still being made, leaving a 16 GiB Freestyle orphan (measured 2026-12-05: 75 of 91 orphans at one minute). `prewarmChatMachine` now asks `predictFreestyleSkipped` (src/server/services/workspace-placement.ts) before it copies.

- It is read-only: it reads the same fleet observation, storage observation, EC2 spend and host health as `decideNewMachinePlacement` (`ec2PlacementContext` reads) and the same limits, and feeds the same unchanged `placeWorkspace`. It answers true only when that result is EC2 (any overflow condition holds: running at the soft cap, estimated storage at `storageOverflowFraction`, total machines at `machineOverflowFrom`, the user at the queue decision, storage full; and EC2 is on, allowed, healthy and under budget).
- It never reserves a Freestyle slot, never creates anything, and never throws. A missing, failed or stale (over `FLEET_OBSERVATION_FRESH_MS`) observation is unknown, which gives no overflow evidence, so the answer is false and the chat is prewarmed as before. A chat whose machine size does not fit one EC2 slot is also prewarmed (placement keeps it on Freestyle).
- On true the copy is skipped and the chat's prewarm receipt is marked swept, so nothing waits for it. The first turn still runs `decideNewMachinePlacement` on its own; the prediction never changes that decision. A wrong guess means a slightly slower first start (predicted EC2, placed Freestyle) or a copy the post-create check and the orphan sweep delete (predicted Freestyle, placed EC2).
