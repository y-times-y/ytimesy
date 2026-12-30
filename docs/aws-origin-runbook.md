# AWS origin runbook

The origin is one small ARM instance that runs two Node processes behind a
Cloudflare Tunnel, so the CPU-heavy edge routes and the web app stop billing
Worker CPU and requests. Design and numbers: `docs/aws-origin-plan.md` (branch
`plan/aws-origin`), `docs/web-node-origin.md`. Code: `infra/alchemy/origin.run.ts`
(stack `ytimesy-origin`), `infra/origin/user-data.sh`, `scripts/publish-origin.ts`.

Status: written, NOT applied. Nothing here has run against AWS or Cloudflare.
The stack ships dark: it adds `origin.ytimesy.com` only. No traffic uses it
until the cutover steps below.

## What exists

| Piece | Where |
|---|---|
| 1 instance, `c7g.large` (2 ARM vCPU, 4 GiB), Ubuntu 24.04, 20 GiB gp3, default VPC public subnet in us-east-1, no inbound rules, no ALB, no NAT | Auto Scaling group `ytimesy-origin`, min 1 max 2, no scaling policy |
| `ytimesy-origin-edge` (box sockets, Claude relay, git: `src/server/origin/main.ts`) on 127.0.0.1:8787 | systemd |
| `ytimesy-origin-web` (`.output/server/index.mjs`) on 127.0.0.1:3000 | systemd |
| `ytimesy-origin-cloudflared` (the tunnel connector) | systemd |
| `ytimesy-origin-update.timer`, every minute: applies the release the pointer names | systemd |
| Tunnel `ytimesy-origin-production`, proxied CNAME `origin.ytimesy.com` | Cloudflare |
| `origin.ytimesy.com`: `/box/v1`, `/claude-code`, `/git`, `/machine-git/grant`, `/delta`, `/health` go to 8787; everything else to 3000 (`/healthz` is the web server's) | tunnel ingress |
| Release tarballs `releases/<hash>.tgz` | S3 `ytimesy-origin-releases`, private |
| Settings | SSM Parameter Store, standard tier SecureString, `/ytimesy/origin/*` |
| Logs | CloudWatch `/ytimesy/origin`, 14 days |
| Alarms | `ytimesy-origin-status-check`, `ytimesy-origin-cpu-high` (console only: no notification target) |

The instance role can read the release prefix, `/ytimesy/origin*` and decrypt
through SSM, and write logs. Nothing else. No SSH: use SSM Session Manager only
if the role is extended for it (it is not today); otherwise read CloudWatch Logs.

## Deploy

One-time infrastructure (needs the AWS keys and `CLOUDFLARE_DEPLOY_TOKEN`):

```
node --import tsx scripts/infra.ts plan   aws-origin --stage production
node --import tsx scripts/infra.ts deploy aws-origin --stage production --confirm-production
```

The plan guard (`scripts/infra-plan-guard.ts`) refuses a plan that deletes,
replaces, orphans or unbinds anything, or adopts without `--adopt-existing`.
This stack is new, so the only acceptable plan is create-only (12 resources).
All stateful resources are also `RemovalPolicy.protect()`.

Each release (from a clean checkout of origin/main, like every production deploy):

```
YTIMESY_ORIGIN_PUBLISH=1 node --import tsx scripts/deploy-production-from-secret.ts --confirm-production
# or on its own:
node --import tsx scripts/publish-origin.ts [--dry-run | --env-only | --rollback]
```

`deploy-production-from-secret.ts` is extended minimally: when
`YTIMESY_ORIGIN_PUBLISH=1` and the Workers deployed, it runs
`scripts/publish-origin.ts` with the same `PRODUCTION_ENV_FILE` and
`SUPABASE_CA_CERT` secrets, passing only `AWS_*` and `YTIMESY_ORIGIN_SET_*`
variables. A failed publish is reported and does not undo the Worker deploy.

`publish-origin.ts` builds (`pnpm build:node`, `scripts/build-origin.ts`),
uploads one tarball named by its content hash, writes one SecureString per
variable under `/ytimesy/origin/env/`, deletes variables no longer wanted, and
moves the pointer (`/ytimesy/origin/release`, previous in `release-previous`,
then `env-rev`) last. Settings: the production env file minus deploy-only
credentials, `DATABASE_SSL_CA` from `SUPABASE_CA_CERT`, and these must be given
as `YTIMESY_ORIGIN_SET_<NAME>` project secrets (publish refuses without them):
`DATABASE_URL` (Supabase session pooler, port 5432, `sslmode=verify-full`, no
`sslrootcert`), `YTIMESY_EDGE_URL`, `ORIGIN_SHIM_SECRET`,
`YTIMESY_ORIGIN_SHIM_URL`, `YTIMESY_ORIGIN_SIGNING_SECRET` (the shim secrets are
the same value the edge Worker holds). Also set here, not by default:
`YTIMESY_ORIGIN_CRON=1` (the origin joins the minute-cron election),
`DATABASE_POOL_MAX`.

On the instance, within a minute (`ytimesy-origin-update`): download, check the
hash in the name, extract, `pnpm install --prod --frozen-lockfile` (arm64
binaries), write `/run/ytimesy-origin.env` (tmpfs, root only), switch the
`current` symlink, restart both services, wait up to 60 s for both `/healthz`.
A release that fails is rolled back to the previous one and remembered in
`/opt/ytimesy/bad`, so it is not retried until the pointer changes. The last 3
releases stay on disk.

Why in place and not rolling: with one instance and one user, a new instance
plus a drain costs a second instance-hour and a tunnel with two connectors for
a gap of a few seconds. `systemctl restart` sends SIGTERM, `/healthz` turns 503,
requests finish (15 s), and the gap is covered by the Worker fallback (below).
When there are two instances, apply releases one at a time (stop the other's
timer, or raise the pointer after the first reports healthy).

## Rollback

| What | How | Time |
|---|---|---|
| Bad release | automatic on the instance (health check); or `publish-origin.ts --rollback` | under 2 min |
| Boxes off the origin | remove `YTIMESY_ORIGIN_URLS` from the edge Worker's env and deploy; boxes use `edge.ytimesy.com` again at their next register. Nothing else changes | one Worker deploy |
| Boxes waiting for work off the origin | set `YTIMESY_CLAIM_ORIGIN_URLS=off` for the deploy; heartbeats stay on the Worker, so every box hears it within 20 s. A box also goes back by itself when a claim there fails | one deploy |
| Web off the origin | the app host's DNS back to the Worker (cutover step 5, reversed) | minutes |
| Whole origin | do both lines above, leave the instance running, then investigate. Do not delete the stack: every resource is protected | |

Never delete the web Worker or its custom domain to "switch back": deleting a
Worker custom domain deletes its DNS record. Only change which of the Worker
route or the tunnel CNAME answers.

## Health checks

```
curl -fsS https://origin.ytimesy.com/health     # edge origin on 8787: {"ok":true,"draining":false,"build":...}
curl -fsS https://origin.ytimesy.com/healthz    # web server on 3000
```

On the instance (CloudWatch Logs `/ytimesy/origin`, one stream per instance id;
`-boot` is cloud-init): `ytimesy-origin-update: release <id> is healthy` after
each release. Unit logs are in the same stream. Alarms in the CloudWatch console:
status check and CPU above 80% for 15 minutes (grow the instance).

## When the origin is down

The Worker path stays deployed and is the fallback for everything the origin
serves for boxes (`edge.ytimesy.com` serves the same `/box/v1`, `/claude-code`,
`/git` routes). Boxes that cannot reach an origin URL use the Worker. Cost while
it is down is Worker CPU and requests (the bill the origin exists to avoid), not
an outage. Web: until step 5 of the cutover the app still runs on the Worker; after
it, an outage means the app is down until DNS is pointed back at the Worker. The
Auto Scaling group replaces a failed instance (EC2 status checks, 10 minute
grace) and the new one installs itself from SSM and S3 with no human step; a
replacement takes roughly 5 to 10 minutes (package installs, `pnpm install`).
If the tunnel is the problem (instance healthy, hostname 530/1033), restart
`ytimesy-origin-cloudflared` (a replacement instance does it).

## Resize

Change `ORIGIN.instanceType` in `infra/alchemy/src/origin-fleet.ts` (the one
constant; `c7g.xlarge` is 4 vCPU / 8 GiB), update `instanceMonthlyUsd`, plan and
deploy the stack (a launch template update), then replace the instance: raise the
group's desired capacity to 2, wait for the new instance to apply the release,
lower it to 1 (the group ends the older instance; its SIGTERM drains). Both
connect to the same tunnel, which spreads requests. Do not add scaling policies
without a budget: scaling out doubles the bill.

## Cost (us-east-1, list prices, monthly, to be re-checked in AWS billing)

| Line | $ |
|---|---|
| c7g.large on demand, $0.0725 x 730 h | 52.93 |
| Public IPv4, $0.005 x 730 h | 3.65 |
| EBS 20 GiB gp3 | 1.60 |
| CloudWatch logs (about 2 to 5 GB ingest at $0.50) | 1 to 3 |
| 2 alarms | 0.20 |
| S3 releases (a few hundred MB), SSM standard parameters, KMS `aws/ssm`, Cloudflare Tunnel, ARM Node | about 0 |
| Data transfer out, first 100 GB free, then $0.09/GB (unmeasured; assets are cached by Cloudflare) | 0 to 30 |
| **Total** | **about $60 to $62 fixed, up to about $90** |

Cloudflare: Workers Paid $5, unchanged. Resizing to `c7g.xlarge` adds about $53.

Credit runway: existing AWS spend is about $350 to $410 a month, so with the
origin about $410 to $470 (to about $500 with transfer). Per $1,000 of credits
remaining that is about 2.1 to 2.4 months, so $3,000 of fresh credits would last
about 6.4 to 7.3 months against 7.3 to 8.6 months without the origin. The
credits are "already drained" per the owner: use the console's remaining balance
for the real runway. The origin does not reduce AWS spend; it removes Worker
overage.

## Cutover checklist

Each step is separate and reversible. Stop at any step.

1. Infra: plan, confirm it is create-only, deploy `aws-origin`. Check the
   CloudFormation-free state: instance running, `ytimesy-origin-cloudflared`
   active (log line "Registered tunnel connection"), `origin.ytimesy.com`
   answers 502/404 until a release exists. The existing `ytimesy.com` and
   `edge.ytimesy.com` records were not touched: check the DNS list is unchanged
   apart from the new `origin` CNAME.
2. Settings and release: set the `YTIMESY_ORIGIN_SET_*` secrets, run
   `publish-origin.ts --dry-run`, then publish. Wait for "is healthy" in the logs.
3. Prove it dark: `curl https://origin.ytimesy.com/health` and `/healthz` return
   200. A box socket without a grant returns an auth error from the origin, not a
   gateway error. Log in to the app at the Worker URL as usual (unchanged).
4. Boxes: set `YTIMESY_ORIGIN_URLS=https://origin.ytimesy.com` in the edge
   Worker's production env and deploy. Boxes learn it at their next register;
   watch Worker CPU and requests fall, and origin CPU in CloudWatch. One owner
   chat first. Rollback: unset it.
5. Web (after steps 1 to 4 have run a full day without a CPU alarm). Not
   verified: the exact Cloudflare behaviour of moving a host from a Worker
   custom domain to a tunnel CNAME. Rehearse on a throwaway hostname first
   (add it to `originIngress`, point a spare name at the tunnel) and
   confirm sign-in (cookies, `APP_URL`, GitHub callbacks) there. Then: add the
   app host to the tunnel's ingress in code (separate change), release the Worker
   custom domain for that host only as the one step that removes its DNS record,
   and create the proxied CNAME to the tunnel straight away. A gap of seconds
   to minutes is possible. Keep the Worker deployed. Rollback: delete that CNAME,
   re-attach the Worker custom domain (the deploy script's `YTIMESY_GO_LIVE` gate
   owns it).
6. Cron (optional, later): set `YTIMESY_ORIGIN_CRON=1` through
   `YTIMESY_ORIGIN_SET_YTIMESY_ORIGIN_CRON` and publish with `--env-only`.

## Several web processes per instance (`YTIMESY_WEB_PROCESSES`)

One Node process uses one core (about 3 signed-in page loads per second), and Cloudflare keeps a client on one connector, so a burst can pin one instance's web process while the others idle. `YTIMESY_WEB_PROCESSES=N` (1 to 16, unset = 1 = the old single process) runs `ytimesy-origin-web` as a Node cluster: the primary forks N workers that share `:3000` (the primary accepts connections and hands them to workers round robin; WebSocket upgrades and streams run inside the worker that got the connection).

- Set it like any origin setting: project secret `YTIMESY_ORIGIN_SET_YTIMESY_WEB_PROCESSES=4`, then `publish-origin.ts --env-only`. The unit reads it from `/run/ytimesy-origin.env`; nothing is hardcoded. The instance type is changed separately (N should not exceed the vCPUs: c7g.large has 2, so use 2 there, 4 after moving to a 4-vCPU type). The edge unit ignores it.
- Memory: `NODE_OPTIONS=--max-old-space-size=1536` applies to each worker, so N workers can use N x 1.5 GB at worst; check the instance has room.
- Drain: SIGTERM (systemd signals the whole group; the primary also signals each worker) makes every worker stop accepting, turn `/healthz` to 503, finish requests for `YTIMESY_SHUTDOWN_GRACE_MS` (10 s), then exit; the primary exits 0 when all are gone and kills stragglers 5 s after the grace.
- A worker that dies is restarted in its slot after 0.5, 1, 2, then 5 s. More than 10 deaths in 60 s makes the primary exit 1 (systemd then restarts the unit every 3 s; a release that never turns healthy is rolled back by the update script).
- Hub wakes: the primary alone holds the user hub's LISTEN connection and relays each notification to every worker over IPC; the 3 s / 15 s poll covers a worker restart or a listener reconnect.
- The cron election runs in worker slot 0 only. Per-worker lines in the log carry `label: index.mjs#wN` and `pid`.
- Database connections (Supabase session pooler: 45): per instance `N x DATABASE_POOL_MAX` (web) `+ DATABASE_POOL_MAX` (the edge process uses the same variable) `+ 1` (hub listener). At startup the primary warns when that times `YTIMESY_ORIGIN_INSTANCES` (default 2) exceeds `YTIMESY_DB_CONNECTION_BUDGET` (default 40). Recommended for 4 workers on 2 instances: `DATABASE_POOL_MAX=3` gives 16 per instance, 32 in all. (4 workers at pool 5 would be 26 per instance, 52: over the limit.) A rolling replacement that briefly runs a third instance adds 16.

## The app host on the origin (cutover done 2026-12-03)

`ytimesy.com` is a proxied CNAME to the origin tunnel; the web Worker keeps no route and stays deployed.

- The tunnel serves the app host (`ORIGIN_APP_INGRESS_ONLY`); the stack never creates its DNS record.
- Every production deploy asks Cloudflare DNS where the app is served from (`appHostOnTunnel`). On the origin it needs `YTIMESY_ORIGIN_PUBLISH=1` and AWS credentials, publishes the origin with the same build before the smoke check, and rolls the origin back with the Workers if the check fails.
- The origin's settings come from the settings the deploy computes for the web Worker (`publishOrigin`); a setting the Worker only holds from an older deploy (TOKEN_VAULT_KEY, YTIMESY_ADMIN_USER_IDS, the Codex tunnel URL and key) must be passed as `YTIMESY_ORIGIN_SET_<NAME>`.
- "Add visitor location headers" is on for the zone (the origin has no `request.cf`).

Roll back to the Worker (the Worker is still deployed): delete the `ytimesy.com` CNAME, then attach the custom domain again with
`PUT /accounts/<id>/workers/domains` `{ "hostname": "ytimesy.com", "service": "ytimesy-web-production", "environment": "production", "zone_id": "<zone>" }`.
Deploys notice the change by themselves (the record is an AAAA again) and stop publishing the origin.

## Blue/green releases (no dropped requests, no mixed builds)

Without this, both servers apply a new release within seconds of each other and
restart together (on 23% of earlier releases they were within 10 seconds), so
nothing serves for a few seconds; and both share one tunnel, so even a lone
restart fails the requests the tunnel still sends it.

How `scripts/publish-origin.ts --rolling` does it (update script in
`infra/origin/user-data.sh`, tested in `tests/origin-update-script.test.ts`;
steps in `scripts/origin-rollout.ts`). It writes `/ytimesy/origin/rollout`, a
list like `i-a=out,i-b=serve`, and each server polls it every 2 seconds while
it waits:

1. `a=out,b=serve`: a leaves the tunnel, applies the release and stays out; b
   keeps serving the old build to everyone.
2. a reports healthy. `a=serve,b=serve`: a rejoins the tunnel (the deploy waits
   10 seconds for it to connect).
3. `a=serve,b=out`: b leaves, so every request goes to a (new build); b applies
   the release and stays out until healthy.
4. `*`: b rejoins. A hold nobody touched for 30 minutes (a deploy that died) is
   ignored, and a fresh server never waits.

A server that rejects the release rolls back, rejoins and the deploy stops with
the other server still on the old build; `--rollback` clears the hold.

A page from either build finds its files whichever server answers. Each server
serves the earlier releases' hashed files under `/assets/` from disk
(`YTIMESY_PUBLIC_FALLBACK_DIRS`, set by the update script). The next release's
are not on an old server's disk yet, so the publish uploads them to
`s3://ytimesy-origin-releases/releases/assets/` before any server hears of the
release, and a server reads a file it lacks from there
(`src/server/node/released-assets.ts`). A file nobody has is a 404 with
`no-store`; without it Cloudflare keeps the 404 for everyone.

On since 2026-12-10: both servers run this update script. The Deploy origin
workflow rolls when the `production` environment's `ORIGIN_ROLLING` variable is
`true`. The full Production deploy always rolls; until 2026-12-22 it did not,
so each server switched on its own minute timer and pages lost their styles.

A change to the update script itself reaches the servers only by deploying the
AWS origin stack (`node --import tsx scripts/infra.ts deploy aws-origin`) and
then replacing them one at a time: `aws autoscaling start-instance-refresh
--auto-scaling-group-name ytimesy-origin --preferences
MinHealthyPercentage=50,InstanceWarmup=300`. Do it in a quiet window. With an
old script on a server, `--rolling` waits eight minutes for a log line that
never comes and fails.
