# Workspace host autoscaling

Already on main (#149, 2026-12-02): the hosts scale the fleet themselves. This page records how it works,
the knobs, the cost, and the gaps that remain.

## How it works

- Group `ytimesy-workspace-host`: min 0, max 8, r6i.2xlarge on-demand (`infra/alchemy/src/workspace-host-fleet.ts`).
- Every host heartbeat answer carries the fleet totals (hosts, capacity, free slots; `recordWorkspaceHostHeartbeat`,
  hosts heard in the last 2 minutes). The scaler in each host (`infra/workspace-host/scaler.mjs`) decides:
  - Out: free slots under max(16, 20% of capacity) and no host still starting and desired under max: desired +1
    (+2 under 6 free slots), `SetDesiredCapacity`.
  - In: this host holds no workspace, running or stopped, for 20 minutes, the fleet has at least 2 hosts, desired is
    above max(group min, 1), and the other hosts keep at least 40 free slots: `TerminateInstanceInAutoScalingGroup`
    on itself with decrement.
- Why host-side: only a host knows whether it holds workspaces (stopped ones keep their disk), and the host role
  (`infra/alchemy/aws-hosts.run.ts`) already limits calls to this group. No app job, no AWS credentials in the app.

## Off by default: the host runs only when Freestyle needs it

Added 2026-12-04 (branch `ec2-off-by-default`). Off until `YTIMESY_EC2_HOST_SCALING=on` on the origin; unset or `off` keeps
the group as it is (the kill switch). Runs in the origin's minute cron (`src/server/node/origin.ts`, the node that wins
the tick), in `src/server/services/workspace-host-scaling.ts`, with the origin's instance role (`ytimesy-origin`) and the
same SigV4 client the hosts use (`infra/workspace-host/scaler.mjs`). Decisions are pure (`src/domain/workspace-host-scaling.ts`).

- Wake: Freestyle running count (the `infrastructure` observation, fresh within 15 minutes) at or above `YTIMESY_EC2_WAKE_AT`
  (default 28, soft cap 36) and the group's desired is 0: `SetDesiredCapacity` 1. Never above 1; the host scales itself out
  after that. An owner-trial user (`YTIMESY_EC2_PREFER_USERS`) with a running chat or a write in the last 30 minutes, or
  `YTIMESY_EC2_FIRST=1`, also wakes it and keeps it up. The test account never does, even when it is named there: every
  deploy's check writes chats as it. To rehearse on EC2, name another account or set `YTIMESY_EC2_FIRST=1` for that time.
- Wake on new chats: with the group at 0, also wake when `YTIMESY_EC2_WAKE_AT_NEW_CHATS` (default 15) new root chats were created within the burst window (3 minutes, 5 a minute). A burst fills Freestyle with paused machines, so the running count stays low while the 100 machine and 55 percent disk lines come up; the host takes about 4 minutes to boot, so it has to start early (2026-12-06, stage Y: woken 4 minutes into the burst, ready 4 later, Freestyle at 176 machines first). A rate, not a machine count, because saved machines sit near 100 on an ordinary day.
- Scale to zero: count below `YTIMESY_EC2_LOW_BELOW` (default 20) for `YTIMESY_EC2_SCALE_DOWN_GRACE_MINUTES` (default 30), then
  all of: no EC2 chat with a turn running; every root EC2 chat saved (below); every host answers and holds no running
  workspace (the idle reaper stops untouched ones after 10 minutes; a running command keeps its workspace busy). The checks
  run again right before the call. Then `SetDesiredCapacity` 0.
- Safely recoverable means: the chat's work tree was pushed to its hidden `refs/ytimesy/wip/<chat>` ref after the last write of
  any chat on that machine (`agent_session.ec2_wip_saved_at` >= max `updated_at` of the machine's chats; set by the turn-end
  save and by this check, from the time the push began). Unsaved chats are pushed first (12 a minute, 3 at a time), the host
  stays up that minute, and the next minute checks again. A failed push, or a chat with no repository, keeps the host up.
  A failed push never lets the host scale down (its disk may hold the only copy of the work). Instead, once scale-down has
  been due for 2 hours and a save still fails (or a chat has no repository), the owner gets one email per UTC day
  (`host-scale-down-blocked`, in `src/domain/owner-alerts.ts`) with the count only, never a chat, user or project. The host
  scales down by itself once those chats save or are deleted.
- What the work-in-progress save leaves out: untracked files inside regenerable folders (`REGENERABLE_FOLDERS` in
  `infra/workspace-host/workspaces.mjs`: node_modules, .next, .nuxt, .svelte-kit, .turbo, .parcel-cache, .cache,
  __pycache__, .venv, venv, .pytest_cache, .mypy_cache, .tox, .gradle, .pnpm-store, .npm), at any depth, and only when no
  .gitignore already covers them. Tracked files, all changes to them and every other untracked file are saved. dist, build,
  out, target and vendor are not excluded (they can hold hand-written files). The Freestyle checkpoint export
  (`src/server/adapters/checkpoints/guest.ts`) uses the same list. A checkpoint's 20 MB limit counts git history (packed
  plus loose objects, times 4/3 for base64), which cannot be excluded.
  A chat whose workspace the host no longer has holds nothing to lose and counts as saved. This is decided in
  `src/server/adapters/ec2-workspace/host-scaling-checkpoint.ts`: a host answering `missing`, or a 404 (no host has the id)
  while every host answers its health check, marks the chat saved (`ec2_wip_saved_at` = now, no new column) and logs one
  counts-only line (`ec2.wip_workspace_gone`). A 404 while any host is silent, or no host is listed, proves nothing (the
  client's lookup reads a silent host as "not there") and counts as a failed save. A workspace that is there but cannot be
  pushed stays failed and keeps the host up. The next turn of a chat whose
  workspace is gone takes the existing lost-workspace path (`recreateLostEc2Workspace`: recreate from the repository plus the
  saved tree, or move to Freestyle).
- Why app-driven, not the host's own retire rule: that rule needs a host with no workspace, running or stopped, for 20
  minutes, and nothing deletes stopped workspaces (their disk stays), so it is never reached while chats exist. Deleting them
  would need the same save check anyway; the app already knows turns, chats and saves, so it asks for 0 directly. The ASG
  terminates the instance and the host's shutdown runs its own `checkpointAll` as a second net.
- Rate limit: at most one wake or scale-down per `YTIMESY_EC2_SCALE_MIN_GAP_MINUTES` (default 5), shared across origin nodes
  through `workspace_host_scaling`. One JSON log line per decision (`event: "ec2.host_scaling"`: wake, scale-to-zero, hold, skip,
  failed); an unchanged hold or skip repeats at most every 15 minutes.
- Apply, in order: (1) migration `20261204010000_workspace_host_scaling.sql`; (2) deploy the code (nothing changes yet);
  (3) IAM: `infra/alchemy/origin.run.ts` adds inline policy `origin-workspace-host-scaling` (Describe, and SetDesiredCapacity on
  this group only) to `ytimesy-origin`; (4) set `YTIMESY_EC2_HOST_SCALING=on` in `/ytimesy/origin/env/` and roll the origin.
  Turn it off by removing the variable.

Cost with this on: about $0 while Freestyle stays under the wake mark (min 0, no host), and about $0.56/h, $13.4/day per host
while up (a wake keeps it at least the 30-minute grace plus the checks, about $0.30 minimum per wake).

## Burst scale-out: ordering hosts from demand, not free slots

Added 2026-12-05 (branch `fix-host-scale-out`). Production load test 2026-12-05: in 3 minutes about 60 chats landed on EC2
(Freestyle was full), the group stayed at 1 host (82 slots) and never scaled out.

How fast scale-out reacted before:
- The host scaler runs on each heartbeat answer (every 15 s, `HEARTBEAT_EVERY_MS`), but the totals only count hosts heard in the
  last 2 minutes, and it acts only when fleet free slots are below max(16, 20% of capacity); with one 82-slot host that is
  below 17 free, i.e. after 65 or more of the 82 slots are taken.
- It then adds one host (two under 6 free) and does nothing more while desired is above in-service (a host is starting). A new
  host takes about 4 minutes from the call to its first heartbeat (the code comment in `workspace-host-scaling.ts` said 1.5
  minutes; the observed figure is minutes; `YTIMESY_EC2_BOOT_MINUTES` sets the planning value, default 4).
- Worst case from the first overflow placement to a second host taking chats: about 15 s (poll) + 4 min boot, and by then the
  rate of 20 placements a minute has filled 80 slots. The step is +1 or +2 hosts per boot, so a burst needing 3 hosts takes up
  to two boots (8 minutes). The origin wake only ever goes 0 to 1.

The rule (pure: `decideBurstScaleOut` in `src/domain/workspace-host-scaling.ts`; the adapter only gathers inputs): when
Freestyle's running count is at or above the wake mark and the group already has a host (desired at least 1), compare
- demand: EC2 chats created in the last `YTIMESY_EC2_BURST_WINDOW_MINUTES` (default 3) divided by the window, times
  `YTIMESY_EC2_BOOT_MINUTES` (default 4), plus 16 slots kept free;
- supply: free slots of hosts that answered, plus slots of hosts already starting (desired minus in service, at the observed
  slots per host, 40 when unknown).
A shortfall orders all hosts it needs in one `SetDesiredCapacity`, bounded by the group max and by the day's EC2 budget (each
ordered host must fit one host-hour of the remaining `YTIMESY_EC2_DAILY_BUDGET_USD`, using placement's spend estimate; an unknown
spend orders nothing). Example: 60 placements in 3 minutes is 20 a minute, 80 slots over a boot plus 16 is 96 needed against 22
free, so one more host; 120 in 3 minutes orders two at once.

It repeats at most once a minute (shared claim row with wake and scale-down, one-minute gap); hosts already starting count as
supply, so repeats do not over-order. Scale-down is untouched: it still needs the count below the low mark for the grace
period, no turn running, every chat saved, and no resident workspace. Off with the rest of the feature
(`YTIMESY_EC2_HOST_SCALING` not `on`). Needs no new permission (same Describe and SetDesiredCapacity).

`ec2.host_scaling` decisions added: `scale-out` / `placement-burst` (with `from`, `to`, `add`, `perMinute`, `needed`,
`available`); holds `burst-covered`, `burst-at-max`, `burst-over-budget`, `burst-demand-unknown`, `burst-no-demand` (no EC2 placements in the window: nothing to cover, so the free-slot floor never orders a host by itself) (with the numbers and the
`underlying` hold reason); skip `rate-limited`.

## Knobs

Thresholds are constants in `SCALER` (`scaler.mjs`), changed by code, not env. Env on the host:
`WORKSPACE_HOST_SCALING=off` (turns the scaler off), `WORKSPACE_HOST_ASG` (group name), `WORKSPACE_HOST_REGION`.
Group min/max are `minSize`/`maxSize` in `workspace-host-fleet.ts`.

## Cost

One host at baseline: r6i.2xlarge $0.504/h plus 500 GiB gp3 about $0.055/h, so about $0.56/h, about $13.4/day,
about $408/month. Each extra host adds the same while it exists. Min 0 means an empty fleet costs nothing.

## Failure modes and known gaps

- No scale-in protection: a host with workspaces is protected only because only an empty host retires itself.
  Manually lowering desired capacity, or any other ASG scale-in, can pick a loaded host.
- No draining: a host can retire just as the edge places a workspace on it (race between the 20-minute empty
  check and placement). A create that fails for lack of slots does not trigger a scale-out; only free-slot totals and the burst rule above do.
- Scale-out takes a host boot (minutes); creates in that window see no room. No warm pool exists (stopped,
  pre-initialized instances would cut the wait; not added here, it changes the launch template and needs a deploy).
- If the last host retires or fails, no host is left to scale out. With `YTIMESY_EC2_HOST_SCALING=on` the origin wakes a group at 0 (above); with it off, nothing does.
- Heartbeats stale for 2 minutes drop a host out of the totals, which can trigger a needless scale-out.

## Placement reservations and the Freestyle cap

Freestyle runs 40 machines at once; placement overflows to EC2 from 36. The running count is refreshed about
once a minute, so a burst (production 2026-12-05: 10 users x 57 chats in 2.5 minutes) used to place dozens of
chats on Freestyle before the count moved, and Freestyle answered 429 LIMIT_EXCEEDED about 500 times.

- Each placement that stays on Freestyle is recorded in `freestyle_placement_reservation` (one row: the
  observation it read, a counter, a touch time). One upsert both takes the number and counts, so concurrent
  placements get different numbers (works through the transaction pooler). Placement uses observed count +
  reservations made since that observation (this placement's own is not counted against itself). A newer
  observation restarts the counter; a row untouched for 5 minutes is ignored. A placement that goes to EC2 or the
  queue gives its reservation back. A failed reservation read places as before. Counting is conservative: a
  reservation made just before an observation may also be in it, so the count can be briefly high.
- When Freestyle still refuses a new chat's create at its running cap (429 LIMIT_EXCEEDED), `provisionSession`
  gives up at once (after one make-room pass freed nothing) instead of retrying the full account, and
  `bindAgentSessionMachine` places the chat again with Freestyle counted full: EC2 when it can take it, otherwise
  the refusal surfaces as the calm queued message, as before. Only chats with a placement function (EC2 configured) do this.

## Host repository cache (2026-12-05)

Load test: 30 users x about 20 chats on one repository cloned it about 600 times in minutes; 38 of 81 EC2 placements
failed with `Workspace Git proxy transfer failed` (GitHub throttling). Each host now keeps a bare mirror per repository
(`infra/workspace-host/repo-cache.mjs`) and a new workspace takes its branch from it.

- Where: `/var/lib/workspace-host/repo-cache/r-<lowercased host and full name, anything but a-z0-9.- as _hex>.git`,
  outside every workspace. Env: `WORKSPACE_HOST_REPO_CACHE=off` (kill switch), `WORKSPACE_HOST_REPO_CACHE_DIR`,
  `WORKSPACE_HOST_REPO_CACHE_GIB` (total cap, default 20). The per-repository limit is 2 GiB (`REPO_CACHE.maxRepoBytes`):
  a mirror that grows past it is deleted and the repository is not cached for an hour.
- Access proof: the mirror is used only after the request's own token passes an authenticated
  `git ls-remote <url> refs/heads/<ref>` (30 s timeout) that returns the branch. Failed, denied, timed out or empty
  means no access: nothing is served and the existing direct clone runs (and fails as before). A pass is reused for 20 s
  only for the same (repository, sha256 of token, branch); one ls-remote in flight per such key. A request without a token
  never uses the cache.
- Tip equal to the mirror's branch: hit, no GitHub request beyond the ls-remote. Tip moved or branch missing: one
  `git fetch <url> +refs/heads/<ref>:refs/heads/<ref>` under a per-repository lock (concurrent creates wait, then hit).
  First use of a repository: miss (populates the mirror, same GitHub cost as one clone, once).
- Delivery: the mirror is `docker cp`'d into the workspace at `/tmp/ytimesy-mirror` (under the same lock, so it never
  overlaps a fetch), the checkout script fetches the branch from it into `refs/remotes/origin/<ref>` and sets `origin`
  to the plain URL as before, then the host removes the copy. If that local fetch fails the script runs `git fetch origin`
  as before. `wipRef` still comes from origin; `refs/ytimesy/base`, upstream, bot identity and safe.directory are unchanged.
  Difference: only the requested branch is fetched into `refs/remotes/origin` (other branches arrive on the agent's next `git fetch`).
- Token: reaches git only as per-command `http.extraHeader` env. The mirror has no remote and no URL in its config;
  tests scan every file and name in the cache and the logs for the token.
- Eviction: after each use, if mirrors total over the cap, least recently used (`ytimesy-last-used` mtime) are deleted,
  never one in use.
- Failure: any error (no git on the host, ls-remote, fetch, disk, copy) falls back to the direct clone; the cache never fails a workspace.
- Metrics: one JSON line per create, `message: "repo-cache"`, with `outcome` (`hit`, `refreshed`, `miss`, `fallback`),
  `githubRequestsAvoided` (a direct clone counts as 2 requests; hit with a fresh proof avoids 2, hit with an ls-remote
  avoids 1, refreshed and miss avoid 0) and running `totals` since the agent started.
- Rollout: needs a new host bundle (`scripts/publish-workspace-host.ts`) and `git` on the host (added to `user-data.sh`;
  without it every create falls back, so older hosts are safe).

## Stale never-saved chats (2026-12-05)

A chat on EC2 with no work-in-progress save at all (`ec2_wip_saved_at` null) that has been idle for 72 hours does not
hold a host up (`STALE_NEVER_SAVED_HOURS` in host-scaling-live.ts). A save runs at the end of every EC2 turn, so such a
chat predates saving or its workspace is gone with its replaced host. One of the owner's Nov 30 trial chats kept the
whole group up for hours after the 2026-12-05 tests because the proof that its workspace was gone needs every host to
answer a health check, and a freshly booted host often does not. A chat saved once, however long ago, and every chat
used within 72 hours still hold the host up until saved.
