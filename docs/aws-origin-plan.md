# AWS origin plan: move the CPU-heavy paths off Workers (design, 2026-11-30)

Status: design and feasibility only. Nothing here is built, deployed or measured
on AWS. Every price is an AWS list price quoted from memory (us-east, Linux,
on-demand) and must be re-checked in the AWS pricing pages before a purchase.
Every CPU figure is the owner's measurement of 2026-11-30 (one power user,
account totals) unless a code line is cited.

Parent plan: docs/scale-100-power-users.md (W2, W3). This document answers one
question from it: can a Node service on AWS take the Worker CPU and Worker
request load, so the Cloudflare bill stays at Workers Paid ($5/month)?

## 0. Summary

- Worker CPU is not tunable down to 10 CPU-s/user/day (merged #117/#118 confirm
  it): about 1,500 CPU-s/day of the measured 2,400 is box sockets
  (28 turn-hours/day x 3,600 s x 15 ms/s, section 2) and about 300 is the web
  Worker. Both are plain Node-compatible code that already uses `pg`, `ws` and
  S3-signed R2; only six edge files import `cloudflare:workers`, and all six are
  Durable Object classes (section 1).
- A forwarding Worker cannot be the answer. The budget is 3,333 Worker requests
  per user per day; one user makes 125,000. Forwarding even 3% of that busts the
  budget, and it bills CPU on top. Traffic that must not bill has to reach AWS
  without invoking a Worker: boxes inside the VPC, everything else through
  a Cloudflare Tunnel (orange-cloud DNS to a tunnel, no Worker route).
- Recommended shape: two or more EC2 instances (c6i.xlarge, no ALB, no NAT) in
  us-east-2, running one Node "origin" process each, plus `cloudflared`. About
  $315 to $415 a month for the origin; with the AWS spend already committed
  (about $350 to $410: EC2 workspace host trial, boxes, runner boxes, egress
  proxy) the total is about $700 to $800 a month, so $3,000 lasts about
  4 months (section 3). That matches the "3 to 4 months" in the parent plan.
- The Durable Objects stay on Cloudflare (ModelConversation, UserHub,
  YSquaredCrew, ProjectEnvironment). Node cannot reach a Durable Object, so the
  origin calls a small signed route on a slimmed edge Worker (section 1, 5).
  That Worker keeps Hyperdrive, the DOs, the cron and the Cloudflare-only
  bindings (Artifacts, Workers AI, send_email).
- First slice: the edge box socket and the Claude relay on the origin, boxes
  connecting over private IPs in the VPC (section 5). It removes about 60% of
  today's Worker CPU and nearly all of the 125,000 requests. It does NOT reach
  the CPU budget alone: the web Worker's 300 CPU-s/day and the cron remain, so
  the full web move (slice 4) is required. Total effort: about 5 to 6 weeks of
  agent work for everything, about 2 weeks for slice 1.

## 1. Inventory: what each Worker uses, and what replaces it on Node

### 1.1 Web Worker (`ytimesy-web-<stage>`)

Config: wrangler.web.jsonc:1-46 and the Alchemy resource
infra/alchemy/cloudflare.run.ts:195-215 (the `Web` worker; its `env` lists the
bindings). Entry: src/server.ts. Bindings and the Node replacement:

| Binding / API | Where used | Node replacement | Difficulty |
|---|---|---|---|
| `HYPERDRIVE` (wrangler.web.jsonc:9, 34) | `withWebRequestScope` opens a `pg` Pool per request from `env.HYPERDRIVE.connectionString` (src/server/web/request-scope.ts:66-70, src/server/adapters/database-scope.ts:84) | `database()` already falls back to a process-wide `pg.Pool` from `DATABASE_URL` when no scope is active (src/server/adapters/database.ts:12-37). Origin uses that, pointed at the Supabase pooler. Hyperdrive's multiplexing disappears, see risk R1. | Low code, real capacity work |
| `CODEX_EGRESS` VPC network (wrangler.web.jsonc:10, 35) | `withCodexSubscriptionEgress` wraps each request (request-scope.ts:68) | The AWS Codex egress proxy already exists (docs/infrastructure-overview.md:66, scripts/codex-connect-proxy.py, src/server/adapters/codex-tunnel.ts). Origin calls it directly; the Worker VPC binding is only the fallback. | Low |
| `EXECUTOR` service binding (wrangler.web.jsonc:11, 36) | `withExecutorBinding` for admit/jobs/realtime (request-scope.ts:68, src/server/adapters/executor-fetch.ts:7-22) | `executorFetch` already falls back to a plain `fetch` to the configured URL outside a Worker (executor-fetch.ts:20-22). Origin sets `YTIMESY_*_URL` to the edge Worker. Each such call is one edge Worker request. | Low |
| `EMAIL` `send_email` (wrangler.web.jsonc:22, 38) | `registerAuthEmailBinding` (src/server.ts:94) | REST fallback exists: `sendWithCloudflare` needs `CLOUDFLARE_EMAIL_ACCOUNT_ID`, `CLOUDFLARE_EMAIL_API_TOKEN`, `AUTH_EMAIL_FROM` (src/server/adapters/email.ts:44-60, 146). Rate is tiny. | Low |
| `ARTIFACTS` (Cloudflare Artifacts, memory repos) (wrangler.web.jsonc:24, 39) | `registerMemoryRepos` (src/server.ts:95, src/server/adapters/memory-repos.ts:1-50): reads via the binding; writes via git with a short-lived token | Binding only. Cannot verify a REST API exists. Keep the Memory tab's reads as one signed call to the edge Worker (rare, user-driven), not on the origin. | Medium, small traffic |
| Assets (`dist/client`) (cloudflare.run.ts:200) | static files served free by Workers Assets | Origin serves them with `Cache-Control: immutable` behind a Cloudflare Cache Rule on `/assets/*`, so they come from Cloudflare's cache, not AWS egress. Needs a check that hashed assets carry immutable headers. | Low |
| `WebSocketPair` sockets (src/server/sockets/worker-sockets.ts, live-progress-socket.ts, user-hub-socket.ts, host-socket.ts) | terminal, desktop, live progress, user hub | A Node adapter already exists: `nodeClientSocket` over `ws` (src/server/sockets/node-sockets.ts:1-27, used by the Vite dev server via terminal-ws.ts). Live-progress and user-hub sockets end in DOs, so Node connects to the edge Worker's room routes and pipes. | Medium |
| `placement` targeted aws:us-east-2 (wrangler.web.jsonc:17, 31) | puts the Worker next to the DB | Origin in us-east-2 gets this for free (and 1 ms DB round trips instead of Hyperdrive). | None |
| Build | `YTIMESY_TARGET=cloudflare` adds the Cloudflare vite plugin (vite.config.ts:103-118); otherwise Node dev server | There is no production Node build today. TanStack Start needs a Node server target (Nitro preset) added. Cannot verify it builds cleanly with every route; see risk R3. | Medium |

No `cloudflare:workers` import exists in web code. `grep -rl "cloudflare:workers" src`
returns only src/workflows/pr-repair.ts and these edge files:
src/server/edge/executor.ts:351 (`ModelConversation`),
background-jobs.ts:225 (`BackgroundJobRunner`, an empty shell per
docs/cloudflare-budget.md), user-hub.ts:13 (`UserHub`), y-squared-crew.ts:13
(`YSquaredCrew`), project-environment.ts:76 (`ProjectEnvironment`).

### 1.2 Edge executor Worker (`ytimesy-edge-executor-<stage>`)

Config: wrangler.edge-executor.jsonc:1-73, Alchemy resource
cloudflare.run.ts:164-190 (the `Edge` worker). Entry: src/server/edge/executor.ts
(`handleFetch` 2436-2833, `scheduled` 2269).

| Binding / API | Where | Replacement on Node | Stays on Cloudflare? |
|---|---|---|---|
| Durable Object `ModelConversation` | executor.ts:351; routed from `/turn/start`, room routes, `/delta`, claude MCP forward (claude-code-routes.ts:146-150) | None on Node. Origin calls it through the edge Worker | Yes (below) |
| DO `UserHub` | user-hub.ts:13; per-user push, usage meter (docs/cloudflare-budget.md) | Same | Yes |
| DO `YSquaredCrew` | y-squared-crew.ts:13 | Same | Yes |
| DO `ProjectEnvironment` | project-environment.ts:76; snapshot builds | Same | Yes |
| DO `BackgroundJobRunner` | background-jobs.ts:225, empty shell; jobs are rows claimed by Workers (background-jobs.ts:27-33 comment) | Run `runQueuedJobs` on the origin; jobs that start a turn go via the DO route | Class can go later |
| `HYPERDRIVE` (wrangler.edge-executor.jsonc:32, 63) | 30+ `withDatabaseScope(env.HYPERDRIVE.connectionString, ...)` calls in executor.ts and routes | Process pool on the origin; a `{ connectionString }` shim so the existing handlers run unchanged | Edge keeps it for DO code and cron |
| `CODEX_EGRESS` | turn-box-worker.ts:61, executor.ts:609 | AWS egress proxy | Fallback |
| R2 | No binding. R2 is reached by S3 signing: `presignedR2Url`, `r2Configuration` (src/server/adapters/checkpoints/r2.ts, used in turn-box-bundle.ts:1-50) | Identical code runs on Node | n/a |
| KV, Queues, Workflows | none bound in either config. The `PrRepairWorkflow` class (src/workflows/pr-repair.ts:17, wrangler.pr-repair.jsonc) is a separate development Worker | Not in scope | Stays |
| Cron `* * * * *` (wrangler.edge-executor.jsonc:35, 65; executor.ts:2287-2430) | every minute: model admission, infrastructure (5 min), memory dreams (5 min), refresh/expiry (6 h), `runQueuedJobs`, crew alarm | Needs the DOs for admission (`startClaimedTurn` starts the chat DO), so it stays a Worker until the DO shim exists; later EventBridge Scheduler calls an origin route (free tier covers 1,440/day) which calls the Worker only to start DOs | Stays at first |
| `AI` Workers AI (wrangler.edge-executor.jsonc:40) | `registerMemoryEmbeddings(env.AI)` (executor.ts:2219, 2293, 2440) | REST fallback exists (src/server/adapters/memory-embeddings.ts:78-110, account token) | Either |
| `ARTIFACTS`, `EMAIL` | same as web | same | Same |
| Env secrets | `secretsFor("edge")` from a private JSON file (cloudflare.run.ts:57-65, `YTIMESY_INFRA_SECRETS_FILE`) | SSM Parameter Store, section 4 | n/a |
| `workspace host` tunnels, `WORKSPACE_HOST_TUNNEL_*` (cloudflare.run.ts:109-146) | EC2 workspace hosts | Already Cloudflare Tunnel; the same Alchemy resource type serves the origin (section 4) | Stays |

Routes in `handleFetch` (executor.ts:2710-2832) and where each belongs:

- `/health` -> both. `/box/v1/*` (`isTurnBoxEdgePath`, :2712 -> turn-box-worker.ts) -> origin.
- `/claude-code/*` MCP, feed, messages proxy (`isClaudeCodeEdgePath`, :2727 -> claude-code-routes.ts:100-196) -> origin, except the feed WS and the non-relayed MCP forward, which end in the chat DO (claude-code-routes.ts:112-150) and need the DO shim.
- `/host/v1/*` workspace host (:2710) -> low rate; origin later.
- `/git/*` and `MACHINE_GIT_GRANT_PATH` (:2733, 2749) -> origin (Postgres + fetch to GitHub, no DO).
- Room routes, `/delta`, `/turn/start`, `/jobs/start`, `/environment/start`, `/pr-repair-event` (:2444-2680) -> stay (DO entry).

## 2. Where the CPU is

Measured today (owner): about 2,400 Worker CPU-s/day, 125,000 requests/day,
box socket about 15 ms CPU per second a turn socket is open, web about 300 CPU-s/day.

Turn-hours by kind (docs/scale-100-power-users.md "Update 2026-11-30 (evening)"):
428 + 522 + 40 turns, 55.4 turn-hours over two days, so about 28 turn-hours a day.
28 h x 3,600 s x 15 ms = about 1,500 CPU-s/day for the socket and relay, which is
about 60% of 2,400. The web (300), the cron (1,440 invocations/day, not measured
per tick here) and DO entry make up the rest, about 600. I could not read per-route
analytics, so the 600 split is unverified.

What each socket does (so you can see why it is CPU and why Node is cheaper):

- Box socket (`/box/v1/socket`, turn-box-worker.ts:89-107): every box message
  is answered from Postgres through lease-checked writers
  (turn-box-socket.ts:11-23, 72-100). No DO. A box sends progress every 500 ms.
  It also carries the tunnel for the box's HTTP calls, 32 at a time
  (turn-box-tunnel.ts:1-60), including model streams.
- Claude relay: a held `/claude-code/mcp` request inserts a `claude_call` row and
  polls Postgres 250 ms to 2 s (claude-relay.ts:17-35, 138); the socket pump
  reads rows every 500 ms to 2 s (claude-relay.ts:37-39).
- Per socket the Worker opens its own pool: `turnBoxSocketScope` max 4
  connections (turn-box-scope.ts:29-46). On Workers every connection is paid CPU
  (TLS plus auth, turn-box-scope.ts:33-37 says so); a long-lived Node pool pays that
  once. So 15 ms/s is probably an upper bound on Node, but I assume it anyway.

At 100 users: 2,800 turn-hours a day is an average of about 117 open turn sockets.
Using 15 ms/s: 1.75 cores average for sockets, 0.35 for web SSR (300 CPU-s x 100 /
86,400), plus HTTP and git: about 2.8 cores average (2,400 x 100 / 86,400), with a
peak I assume at 3x, about 8 cores. Memory: about 350 peak sockets, 8 MB max
message (turn-box-socket.ts:27) but typically KBs; assume 2 to 3 GB in total. Both
are assumptions, to be replaced by measurement in slice 1.

### Proposed split

| Traffic | Where | Billed on Cloudflare |
|---|---|---|
| `/box/v1/*` socket, link, HTTP, model proxy | Origin, boxes over private IP (fallback: public hostname via tunnel) | 0 |
| `/claude-code/mcp`, `/claude-code/v1/messages` | Origin (VMs and runner boxes reach it via tunnel hostname; boxes privately) | 0 |
| `/git/*`, git grant | Origin via tunnel | 0 |
| Web: SSR `/`, thread page, server functions, `/api/github/*` | Origin via tunnel (slice 4) | 0 (static assets cached) |
| Auth callbacks (`/auth/*`, GitHub callback) | Origin; they are ordinary routes, no Worker-only dependency found | 0 |
| Chat DO entry: `/turn/start`, room, `/delta`, feed WS, DO RPC shim, `UserHub` sockets | Edge Worker | about 3 to 6 requests per turn |
| Cron tick | Edge Worker at first, EventBridge later | 1,440 invocations/day |

Cloudflare-billed estimate at 100 users, all slices done (assumptions: about 495
turns/day/user from 990 turns in two days; 3 to 6 Worker requests per turn;
3 ms CPU per DO-shim request):

- Requests: 1,500 to 3,000 per user per day, against a budget of 3,333. Tight at
  the top end. Mitigation: one batched call per turn start (placement plus note),
  and a long-lived socket for the shim (socket messages bill at 1/20).
- CPU: 1,500 to 3,000 requests x 3 ms = 4.5 to 9 s per user per day, plus the cron
  (maybe 0.7 to 2.2 s per user per day if a tick costs 50 to 150 ms, unmeasured):
  about 5 to 11 s against a budget of 10. Marginal. The honest statement is that
  this design makes the budget reachable but not proven. The only way to prove it
  is to measure per route after slice 1.
- DO duration: unchanged by this plan, see below.

### Can `ModelConversation` stay on Cloudflare?

Only if Claude Code turns stop holding it. Evidence from the parent plan: a chat
object costs 470 to 600 GB-s per turn-hour, and 22.8 of 55.4 turn-hours in the last
two days were Claude Code controlled from the DO, about 5,900 to 7,500 GB-s a day,
against a per-user budget of about 133 GB-s/day. API, Codex and Grok turns already
run on boxes and no longer hold the object (docs/scale-100-power-users.md update).
So the DO can stay for non-Claude turns, helpers, evaluations and viewers, but the
DO-controlled Claude Code path must move to boxes (the parent plan's next
target). I could not measure the DO cost after #96 to #115 here.

## 3. Hosting choice and cost

Sizing inputs: about 117 average and about 350 peak concurrent turn sockets,
about 2.8 average and about 8 peak cores (section 2), 125,000 requests/day/user
(mostly box HTTP that moves to the origin). Region: us-east-2, because the
database (Supabase Ohio), the Claude runner boxes and the Codex egress proxy are
there (docs/infrastructure-overview.md:66-67). The turn box fleet is in us-east-1
today (infra/alchemy/aws.run.ts:1, FLEET at 40-48); it is stateless and enrolls by
account and role, so moving it to us-east-2 puts everything in one VPC. If it is not
moved, box to origin traffic is cross-region at $0.02/GB and the origin's DB round
trip to Ohio must be measured. Slice 1 can start in whichever region is chosen.

Prices (list, from memory; verify): c6i.xlarge $0.17/h (730 h = $124.10/month);
m6i.xlarge $0.192/h ($140.16); c7g.xlarge ARM $0.145/h ($105.85); Fargate x86
$0.04048/vCPU-h + $0.004445/GB-h; public IPv4 $0.005/h ($3.65/month); ALB
$0.0225/h ($16.43) plus LCUs; NAT gateway $0.045/h ($32.85) plus $0.045/GB; data
transfer out $0.09/GB after the first 100 GB/month; same-AZ private traffic free,
cross-AZ $0.01/GB each way.

| Option | Monthly (2 nodes, 4 vCPU, 8 GB each) | Notes |
|---|---|---|
| **EC2 c6i.xlarge x 2 in an Auto Scaling group, public subnet, Tunnel** | $248.20 + $7.30 IPv4 + $4.80 gp3 + about $3 logs | Same pattern as the box fleet (aws.run.ts, no inbound rules, default VPC). No ALB, no NAT. Scale 2 to 4 on CPU 50%. |
| EC2 c7g.xlarge x 2 (ARM) | $211.70 + the same extras | 15% cheaper; needs a test on ARM first (the Claude runner boxes are x86-pinned, the origin should not be). |
| ECS Fargate x86, 4 vCPU 8 GB x 2 | 2 x ($0.1619 + $0.0356) x 730 = $288 + $7.30 | No instance patching, native rolling deploy; about 16% dearer; private discovery needs Service Connect or Cloud Map. ARM Fargate is $230. |
| ALB in front of either | + $16.43 + about $6 per LCU-month | Not needed with Tunnel plus private IPs. Only useful for blue/green target groups. |
| NAT gateway | + $32.85 + $0.045/GB | Avoid: instances use public subnets and public IPs with no inbound rules, as the boxes do. |
| App Runner | not costed | I believe it does not support WebSockets; unverified, and the box socket lasts hours. Exclude. |
| Lambda container | not costed | 15-minute cap; no inbound long-lived socket. Exclude. |
| Spot | not used | The EC2 workspace host trial found spot reclaimed hourly (git log e41fb4aa); a reclaim kills every socket. |

Origin monthly, recommended option: compute $248 + IPv4 $7 + EBS $5 + logs $3 +
alarms $1 = about $264, plus data transfer out. Transfer assumptions (unmeasured):
web responses and API JSON 0.1 to 0.5 GB per user per day
(300 GB to 1.5 TB a month), prompts to model providers about 1 GB per user per month
(100 GB). At $0.09/GB beyond the free 100 GB: $18 to $126 for web, about $0 to $9 for
providers. **Origin total about $315 to $415 a month.** Cloudflare Tunnel, SSM
standard parameters, and cached static assets cost $0.

Credit runway at $3,000: origin alone 7.2 to 9.5 months. Together with the AWS
spend already running (workspace host trial about $284/month at $9.48/day from
e41fb4aa, 2 to 6 t3.small boxes $30 to $90, 2 runner boxes about $30, egress
proxy about $3: about $350 to $410), the total is about $700 to $800 a month, so
about 3.8 to 4.3 months. Credit expiry is unknown; if it is sooner, the runway is
sooner. After the credits the origin is a cash cost: the owner's goal of zero cost
holds only while credits last. This plan reduces Cloudflare cost, not the total.

### Ingress without an ALB: Tunnel vs Elastic IP

| | Cloudflare Tunnel (`cloudflared`, 2 connectors) | Elastic IP + proxied A record |
|---|---|---|
| Cost | free | $3.65 per IP (already counted) |
| Inbound ports | none (SG with no inbound rules) | 443 open to Cloudflare ranges |
| Origin lock | nothing to attack from outside | SG list of Cloudflare ranges plus Authenticated Origin Pulls (mTLS, free) |
| Failover | connectors load-balance; one dies, the other serves | needs DNS or LB |
| Cost to us | `cloudflared` CPU about 5 to 10% of a core (assumption) | none |
| Precedent in repo | yes: workspace host tunnels (cloudflare.run.ts:109-146, workspace-host-tunnels.ts) | no |

Recommendation: Tunnel. Cloudflare's own docs for proxied WebSockets should be
checked for idle behavior before launch (not verified here); the box socket has
its own keepalive.

Boxes do not use the tunnel: they connect to the origin's private IP on one
port, so their model streams and progress never leave AWS and never touch
Cloudflare. Same-AZ is free; pin the box ASG and origin ASG to the same AZ or accept
$0.01/GB cross-AZ.

## 4. Auth, security, secrets, deploy, rollback

**Who may reach the origin.** (a) Browsers, VMs, GitHub, workspace hosts:
Cloudflare Tunnel only; the instance SG has no inbound rule, as the box SG has now
(aws.run.ts:86-96). (b) Boxes: SG ingress from the box SG on the origin port.
The existing grants still gate every call: Ed25519 box identity and per-turn grant
(turn-box-worker.ts:189-228, `verifyTurnBoxGrant`/`verifyTurnBoxIdentity`), enrollment by
a signed STS call (turn-box-enroll.ts), lease and replay checks in the routes. The
network path is additional, not a replacement. Plain `ws` inside the VPC puts prompts
on the wire unencrypted; decide whether to add TLS with a pinned certificate
(R5). (c) `CF-Connecting-IP` is trusted only from `cloudflared` on localhost.

**Secrets.** Today they are Cloudflare `secret_text` bindings uploaded with the
code from a private file (cloudflare.run.ts:57-65). The origin holds all of them,
which the boxes deliberately do not (`assertTurnBoxHoldsNoSecrets`, docs/turn-runner-boxes.md:343-349):
the origin is a larger target than an isolate (R4). Use SSM Parameter Store
SecureString, standard tier ($0 for up to 10,000 parameters at standard throughput,
default `aws/ssm` KMS key $0), not Secrets Manager ($0.40 per secret per month plus
$0.05 per 10,000 calls: about $20 for 50 secrets). The instance role allows
`ssm:GetParameters` on `/ytimesy/production/origin/*` only; a boot script writes a
root-only env file on tmpfs. IMDSv2, hop limit 1 (as the boxes,
aws.run.ts:107). No SSH; Session Manager for access. The SSM parameters are written
by an extension of scripts/deploy-production-from-secret.ts from the existing
`PRODUCTION_ENV_FILE` account secret, so the owner's secret store stays the single
source (that script already rebuilds the env file privately and deletes it:
deploy-production-from-secret.ts:1-50).

**Deploy.** Reuse, do not invent:

1. Build a Node bundle (new `scripts/build-origin.ts`, like build-turn-box.ts).
2. `scripts/publish-origin.ts` uploads `origin/<sha>.mjs.gz` to the private R2
   bucket and writes the manifest `origin/latest.json` last, the same as
   scripts/publish-turn-box.ts and turn-box-bundle.ts:6-50.
3. Instances run a start script like infra/turn-box/start.mjs: fetch manifest through
   a presigned link, verify SHA-256, run under systemd.
4. Rolling, one node at a time, because one user and two nodes is the simplest
   correct form: stop `cloudflared` on node A (Cloudflare drains it), restart the
   Node process, run the smoke check against `/health` (executorIngressRoute returns
   `{ build }`, src/server/edge/ingress-route.ts:9-11, executor.ts:2447-2452), start
   `cloudflared`, then node B. Box sockets on a restarting node drop and reconnect to
   the other (the box's reconnect and lease logic is the same one a Worker deploy
   exercises). Blue/green needs an ALB or a second tunnel and is not worth it here.
5. Hook into scripts/deploy-production.ts after the Workers step: it already holds
   the deploy lock (scripts/deploy-lock.ts), runs the smoke check on build id
   (lines 460-720) and rolls back with `rollbackStep`. Add the origin as a third
   target in the same smoke check. The AWS side is a new Alchemy stack
   infra/alchemy/origin.run.ts (separate stack, as aws-hosts.run.ts is, so it plans
   without adopting existing resources): launch template, ASG, SG, role,
   SSM parameters' paths (not values), `Cloudflare.Tunnel.Tunnel` and a proxied
   CNAME `Cloudflare.DNS.Record`, protected with `RemovalPolicy.protect()` like the
   rest. scripts/infra.ts already refuses deletions and replacements.

**Rollback.** Pointing the manifest back at the previous sha and restarting is a
single R2 write; keep the last 3 bundles. Traffic rollback is separate and faster:
boxes keep a Worker fallback URL, so setting the box's origin preference off (a
flag in the enroll answer) returns them to `edge.ytimesy.com` (the Worker path stays
deployed through slice 3). For the web, DNS points at the tunnel; rollback is
re-enabling the Worker custom-domain route (unmanaged by Alchemy, the deploy
script's YTIMESY_GO_LIVE gate owns it, cloudflare.run.ts comment before
`workersDev`), which is a one-command change but note memory "Worker delete removes
DNS": never delete the Worker, only change its route.

## 5. Smallest first slice and the ordered breakdown

The slice that removes the most CPU for the least change: **the origin serves
`/box/v1/*` and the Claude relay to boxes in the VPC.** About 60% of CPU, almost
all 125,000 daily requests, the code is already Postgres-only
(turn-box-socket.ts:11-23) and has a narrow socket interface
(`TurnBoxWorkerSocket`, turn-box-socket.ts:32-42). Three DO calls keep the
origin from being standalone:

- `claudeRunnerPlacement` and `noteBoxTurn`: the box ops call the chat DO over RPC
  (turn-box-worker.ts:135-170). Once per turn each, and `noteBoxTurn` on start and
  settle. These become one signed HTTP call to the edge Worker.
- `admit: () => admitQueuedTurns(env)` (turn-box-worker.ts:149) starts turns in
  the DO: the same shim.
- `WebSocketPair` (turn-box-socket.ts:158-170): replaced by a `ws` server socket
  that implements `TurnBoxWorkerSocket`.

Each PR below is sized for one agent, tests first, and ships dark (flag off).

1. **Origin skeleton (PR 1, about 3 days).** `src/server/origin/server.ts`: Node
   `http` plus `ws` server, process pool from `DATABASE_URL`, `/health`, an
   `OriginEnvironment` shim (`HYPERDRIVE: { connectionString }`) so
   `routeTurnBoxWorker` runs unchanged. A `ws` adapter for `TurnBoxWorkerSocket`.
   Tests: run the existing `turn-box-worker-socket.test.ts`,
   `turn-box-routes.test.ts`, `turn-box-link-route.test.ts`,
   `turn-box-socket-cpu.test.ts` and the fake edge (`turn-box-fake-edge.ts`) against
   the origin handler; a new test that two sockets share one pool and the pool
   never exceeds its cap.
2. **DO shim on the edge Worker (PR 2, about 2 days).** A signed route
   (`/internal/do`, HMAC or Ed25519 with a timestamp and nonce, 404 unless
   configured) that exposes only `claudeRunnerPlacement`, `noteBoxTurn`, admission
   and the claude MCP forward for DO-held turns; and an `EdgeDoClient` for the
   origin. Tests: signature, replay, wrong-user grant, only allowed methods, a
   Worker-side test that it calls the same DO methods with the same arguments.
3. **Claude relay on Node (PR 3, about 2 days).** Port `routeClaudeCodeEdge` onto
   the origin. Use an in-process wake when the held request and the box socket land
   on the same node, and Postgres polling otherwise (claude-relay.ts:30-39
   intervals are kept). Tests: claude-relay.test.ts and claude-code-routes.test.ts
   unchanged against the origin.
4. **Infra stack and bundle (PR 4, about 3 days).** infra/alchemy/origin.run.ts,
   origin user data (like turn-box-user-data.ts and its test), SSM paths,
   scripts/build-origin.ts and publish-origin.ts. Tests: the user-data and
   plan-guard tests follow turn-box-user-data.test.ts and infra-plan-guard.
   `node --import tsx scripts/infra.ts plan` must show create-only.
5. **Box discovery and fallback (PR 5, about 2 days).** Origin nodes register their
   private IP and a heartbeat in a table. The enroll answer (one Worker request per
   box boot) returns the list and a preference. `infra/turn-box/start.mjs` and the
   box's `YTIMESY_EDGE_URL` handling try the origin first and fall back to the
   Worker URL. Tests: fake-edge end to end for both targets, origin down, origin
   restart mid-turn (lease and reconnect), and a box that gets a stale IP.
6. **Soak and measure (about 2 days).** Pilot with the owner's chat only
   (`YTIMESY_BOX_TURN_USERS` style list), the same turn-hours as before, and read
   Worker CPU and requests per route. This produces the measured per-route table
   this document lacks. Exit: Worker CPU per day drops by at least the sockets'
   share and the origin shows the CPU per socket (confirms or refutes 15 ms/s).

Slice 1 total: about 14 working days. It does not by itself make the budget.

7. **External ingress for VMs and tools (about 3 days).** Tunnel hostname, set
   `YTIMESY_GIT_PROXY_URL`, claude MCP and messages URLs per user; `/git/*` and
   machine git grant move. Tests: git smart HTTP proxy tests exist
   (`proxyGithubGit`); add the origin handler variant.
8. **Web on Node (about 8 to 10 days).** Node build target for TanStack Start,
   `ws` sockets, `executorFetch` to the edge, Memory tab via the edge, static asset
   cache rules, auth callback checks (session cookies and `APP_URL`), a rehearsal
   (`pnpm rehearsal`, scripts/rehearsal/run.ts) against the Node build and
   scripts/loadtest. Cutover is a DNS change with the Worker route kept as rollback.
9. **Cron and shrink the edge Worker (about 4 days).** Move `runQueuedJobs` and
   housekeeping to the origin via EventBridge Scheduler; the Worker keeps DO entry,
   the shim, Artifacts and AI. Remove the Hyperdrive use that no longer runs there.

Total: about 5 to 6 weeks of agent work (slice 1: 2 weeks; steps 7 to 9: 3 to 4),
plus the DO-Claude-to-box work in the parent plan, which this document does not
size.

What remains on Workers at the end: the chat, hub, crew and environment Durable
Objects with their entry routes, the DO shim, a thin cron or its replacement,
Artifacts and Workers AI users, the tunnel connectors' DNS (not a Worker), and the
development stage.

## 6. Risks and what I could not verify

- **R1: database connections.** The database docs record a 15-slot session pooler
  (docs/database-capacity.md:15-19). Hyperdrive multiplexes today; Node does not. 117
  to 350 sockets share the origin's pool, not per-socket pools of 4. The origin needs
  a pool cap (say 30 per node) and a check of the Supabase compute tier's pooler
  and direct limits. Advisory locks are used (src/server/adapters/advisory-locks.ts),
  so transaction-mode pooling may be unsafe. Not verified. Direct connections are
  IPv6 on Supabase unless an add-on is bought.
- **R2: the 15 ms per socket-second is a Worker figure.** On Node it could be 3 to 5
  times lower (one long-lived pool) or higher (no Hyperdrive, TLS in-process, JSON
  size). The instance count is a guess until slice 1 measures.
- **R3: no Node production build exists.** Only the Vite dev server runs the web on
  Node. A Node preset may need route-level changes (Worker-only APIs, `Fetcher`
  types in web code, `waitUntil` use in request-scope.ts:83-95).
- **R4: blast radius.** The origin holds every secret (token vault key, signing
  keys, database URL). A compromised node is worse than a compromised isolate. The
  boxes' design deliberately holds no secrets. Mitigation: SG with no inbound,
  SSM-only access, narrow IAM, rotation runbook; not a full answer.
- **R5: private traffic is plaintext inside the VPC** unless TLS is added.
- **R6: Worker request budget is tight even after the move** (1,500 to 3,000 vs
  3,333 per user per day) because every DO touch is a Worker request; the cron and
  UserHub sockets are unmeasured.
- **R7: Cloudflare behaviors not checked.** Proxied WebSocket idle limits through a
  Tunnel, the cost of `cloudflared` CPU, whether the `ytimesy.com` custom-domain
  route can be swapped for a tunnel CNAME without a DNS gap (see memory "Worker
  delete removes DNS": add the CNAME first and only change the route).
- **R8: Codex egress.** ChatGPT refuses Cloudflare IPs; whether it accepts a shared
  AWS origin IP for 100 users is unknown. The dedicated proxy has one fixed IP and
  is a single point (docs/infrastructure-overview.md:343).
- **R9: AWS credits are not zero cost.** After they end the origin costs about
  $315 to $415 a month. The credit expiry is unknown.
- **R10: prices and traffic.** All AWS prices were quoted from memory; web and
  provider data transfer are assumptions with an order of magnitude spread.
- Not verified at all: any Cloudflare analytics breakdown by route, the actual
  per-tick cron CPU, Artifacts REST availability, Freestyle region latency if the
  box fleet moves to us-east-2, and whether the present Alchemy AWS provider can
  create Tunnel-ready instances in one stack (the workspace host stack suggests it
  can).
