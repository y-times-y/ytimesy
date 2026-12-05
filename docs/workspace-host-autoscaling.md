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
  check and placement). A create that fails for lack of slots does not trigger a scale-out; only free-slot totals do.
- Scale-out takes a host boot (minutes); creates in that window see no room. No warm pool exists (stopped,
  pre-initialized instances would cut the wait; not added here, it changes the launch template and needs a deploy).
- If the last host retires or fails, no host is left to scale out: nothing wakes a fleet at 0 (min 0).
- Heartbeats stale for 2 minutes drop a host out of the totals, which can trigger a needless scale-out.
