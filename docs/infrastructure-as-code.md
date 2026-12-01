# Infrastructure as code (Alchemy)

Decision (2026-11-24, owner): all infrastructure is managed as code with
[Alchemy](https://alchemy.run) v2, in `infra/alchemy`. Before that it was
wrangler, scripts run by hand, and hand-made AWS resources. The background
and the trade-offs are in [alchemy-assessment.md](alchemy-assessment.md).

## Layout

| Stack | File | Stages | What it owns |
|---|---|---|---|
| `ytimesy-cloudflare` | `infra/alchemy/cloudflare.run.ts` | `development`, `production` | the edge executor and web Workers: code, secrets, Durable Objects, Hyperdrive (lookup), VPC egress, service, email, AI and memory bindings, crons, the edge's custom domain. Development also has the realtime Worker |
| `ytimesy-aws` | `infra/alchemy/aws.run.ts` | `production` | the turn box fleet: IAM role and instance profile `ytimesy-box`, security group, the `/ytimesy/box` log group, launch template, Auto Scaling group, CPU target tracking, alarms |
| `ytimesy-origin` | `infra/alchemy/origin.run.ts` | `production` | the AWS origin (docs/aws-origin-runbook.md): one ARM instance in an Auto Scaling group of 1 to 2 with no inbound rules, the `ytimesy-origin-production` Cloudflare Tunnel and the proxied `origin.ytimesy.com` record only, the connector token as an SSM SecureString, the release bucket, role, log group and two alarms. Run with `scripts/infra.ts plan aws-origin`; new resources only |

- **Package.** `infra/alchemy` is its own package with its own lockfile, so
  its two patches and the beta dependency stay apart from the app. The app
  moved to Effect 4 (`effect` 4.1.5, 2026-11-24, same version as Alchemy),
  but nothing in the app imports Alchemy, and the root `tsconfig.json`
  excludes the package. Install it with
  `pnpm --dir infra/alchemy install --ignore-workspace --frozen-lockfile`.
- **Patches.** `infra/alchemy/patches/` holds two small patches to
  `2.0.0-beta.87`, applied by pnpm:
  - the `vpc_network` Worker binding (`CODEX_EGRESS`). Without it Alchemy
    would turn the binding into a JSON variable, and Codex subscription
    traffic would break;
  - `blockDeviceMappings` on the launch template (the boxes' 20 GB gp3 disk),
    and `instanceMarketOptions` (spot, for the workspace host fleet below),
    both passed through to EC2 as-is.

  An Alchemy upgrade must re-create both patches, or drop them once
  upstream supports these.
- **State.** The Cloudflare state store (`Cloudflare.state()`): a Worker
  (`alchemy-state-store`) and a Durable Object in the account, encrypted at
  rest with a key in Secrets Store. It holds the Worker secrets the stack
  uploads, so it sits in the same trust boundary as the Workers.
- **Not in the stacks.** These are looked up, or stay outside:
  - Hyperdrive configs: looked up by name, because their origin password is
    write-only;
  - the R2 buckets;
  - Supabase (`scripts/db-migrate.ts`);
  - the public app route (gated by `YTIMESY_GO_LIVE` in the deploy script);
  - the Claude runner boxes and the Codex proxy in us-east-2;
  - the pr-repair and probe Workers;
  - DNS zones.

  Add them to a stack the same way (adopt, then protect) when they next
  change.

## How to change infrastructure

Only through `scripts/infra.ts`; never `alchemy deploy`, `wrangler deploy`
or the AWS console:

```sh
node --import tsx scripts/infra.ts plan   cloudflare --stage development --plan-only-local   # reads only
node --import tsx scripts/infra.ts deploy cloudflare --stage development
node --import tsx scripts/infra.ts plan   aws --stage production
node --import tsx scripts/infra.ts deploy aws --stage production --confirm-production
```

Production web and edge code still ship only through
`scripts/deploy-production-from-secret.ts`. It uploads through the
Cloudflare stack (the default since 2026-11-29; `YTIMESY_DEPLOY_ENGINE=wrangler`
keeps the old upload for development), so install the infra package first
(`pnpm --dir infra/alchemy install --ignore-workspace --frozen-lockfile`), and
it publishes the turn box program after every successful smoke check.
Cloudflare refuses a wrangler upload of the production edge since the
adoption: its Durable Objects are declared by the stack.

### Why agents cannot easily break it

1. **The stack refuses to remove things.** Every stateful resource is
   `RemovalPolicy.protect()`: Workers, role, profile, security group and
   Auto Scaling group. A plan that would delete or replace one fails before
   anything is applied, including `alchemy destroy`.
2. **The runner checks the plan, too.** `scripts/infra.ts` applies only a plan
   that `scripts/infra-plan-guard.ts` accepts. It refuses:
   - any delete, replace, orphan or lost binding, whatever the protect
     policy says;
   - an adoption without `--adopt-existing`;
   - in production, creating a resource that already exists there (the
     symptom of a failed read).
3. **It refuses to adopt unless told.** With no state, Alchemy refuses to
   take over resources it did not create (`OwnedBySomeoneElse`).
4. **Stages are fixed.** A stack runs only as `development` or `production`,
   never Alchemy's per-user default stage. The AWS stack runs only as
   `production`.
5. **Production needs proof.** A production deploy needs
   `--confirm-production` and a checkout that contains `origin/main`.
6. **One deploy at a time.** A lock is held per stack and stage on the
   machine (per machine: threads on other machines are not stopped by it).
   Production's failed smoke check therefore rolls a Worker back only while it
   still serves the version this deploy made (`rollbackDecision`); if another
   deploy replaced it, it is left alone (2026-11-26).
7. **Secrets set outside Alchemy are never deleted.** Alchemy deletes only
   secrets it uploaded earlier and no longer declares.
8. **Durable Objects are never deleted.** Undeclared namespaces are kept: the
   Worker upload declares every namespace Cloudflare reports, and is
   rejected rather than deleting one.

## Verified (2026-11-24, read-only, local state, nothing applied)

- **Development Cloudflare plan** (`--adopt`): Edge, Web and Realtime
  **adopted**, no declared property changes, nothing deleted or replaced.
  Without `--adopt` it is refused with `OwnedBySomeoneElse`.
- **Production Cloudflare plan** (production builds, `--adopt`): Edge and Web
  **adopted**. The guard passes.
- **Declared bindings match the live ones** on all five Workers: Durable
  Objects, Hyperdrive, `vpc_network`, service, email, AI, artifacts, plain
  variables, compatibility settings and placement.
- **The Hyperdrive lookup** resolves the right configs, with their origin
  password untouched.
- **The AWS plan** loads, authenticates and starts diffing, then stops at
  `iam:GetRole`: the AWS key cannot read IAM yet.
- **A plan finding.** A web `EXECUTOR` binding that pointed at the edge
  resource's output made the plan show the existing web Worker as `create`
  (its read waits for the edge). It now binds by script name, and the guard
  refuses a production `create` of `Edge`, `Web` or the fleet.

## Rollout state

- **Done 2026-11-24:** state store created; development Workers adopted
  and their chat proofs (Codex and API) passed; production Cloudflare adopted
  and deployed through Alchemy (`YTIMESY_DEPLOY_ENGINE=alchemy
  YTIMESY_INFRA_ADOPT=1`, build `b3f4abc9053b`), smoke checks passed, 72 edge
  and 73 web secrets and every binding intact. The first production run with
  those variables used wrangler, because the secret deploy's clean
  environment dropped them; it now passes them through.
- **Done 2026-11-29:** Alchemy is the default engine (`deployEngine` in
  `deploy-production.ts`); a wrangler deploy of production had failed with
  `provisioned_class_missing_from_config`, nothing went live.
- **Open:** the AWS stack (the deploy key's IAM policy is attached; the plan
  cannot adopt the turn box profile, security group and group, so the guard
  refuses it), then delete the wrangler upload path.

## Rollout (each step needs the owner's go)

1. **Permissions** (AWS, see below), and confirming that the deploy token may
   create the state store (a Worker plus a Secrets Store secret).
2. **Development:**
   `node --import tsx scripts/infra.ts deploy cloudflare --stage development --adopt-existing`.
   It bootstraps the state store and adopts the three development Workers,
   re-uploading their current code. Check:
   - `/health` on the edge;
   - the web loads;
   - a Codex chat (VPC egress) and an API chat both run.
3. **Production Cloudflare:** one deploy with
   `YTIMESY_DEPLOY_ENGINE=alchemy YTIMESY_INFRA_ADOPT=1`, from `origin/main`
   through `deploy-production-from-secret.ts`. Its smoke check and its
   wrangler rollback stay as they are.
4. **Production AWS:**
   `scripts/infra.ts deploy aws --stage production --confirm-production --adopt-existing`.
   The role, profile, security group and group are adopted. A new launch
   template `ytimesy-turn-box-alchemy` is created, the group switches to it,
   and alarms and CPU scaling are added. Running boxes keep running and
   move over as the group replaces them. Then delete the old
   `ytimesy-turn-box` template by hand, and `infra/turn-box/fleet.py`.
5. **Make Alchemy the default** (`deployEngine` in `deploy-production.ts`),
   delete the wrangler upload path and `production-identifiers.ts`'s
   Hyperdrive patching, and point `docs/turn-runner-boxes.md` at
   `aws.run.ts`.

### AWS permissions the deploy key needs

The current key (IAM user `ytimesy-box`) can already do the EC2 and Auto
Scaling writes. It is missing:
- IAM: `iam:GetRole`, `ListAttachedRolePolicies`, `ListRolePolicies`,
  `GetRolePolicy`, `ListRoleTags`, `TagRole`, `UntagRole`,
  `UpdateAssumeRolePolicy`, `UpdateRole`, `AttachRolePolicy`,
  `DetachRolePolicy`, `GetInstanceProfile`, `ListInstanceProfileTags`,
  `TagInstanceProfile`, `AddRoleToInstanceProfile`, and `iam:PassRole` on
  `role/ytimesy-box` only.
- Logs: `logs:DescribeLogGroups`, `PutRetentionPolicy`, `TagResource`,
  `ListTagsForResource`.
- CloudWatch: `cloudwatch:PutMetricAlarm`, `DescribeAlarms`, `TagResource`,
  `ListTagsForResource`.
- Auto Scaling: `autoscaling:PutScalingPolicy`, `DescribePolicies`.

(`Create*` IAM actions are needed only to rebuild a fresh account.) Before
step 4, read the live role's attached and inline policies. The stack
declares exactly `CloudWatchAgentServerPolicy`, and adoption would detach
anything else.

## Workspace host fleet (deployed 2026-11-29, 0 hosts)

An EC2 fleet of workspace hosts, in its own stack `infra/alchemy/aws-hosts.run.ts`
(`ytimesy-aws-hosts`), separate from the turn boxes so nothing has to be
adopted: `HostRole`, `HostProfile`, `HostSecurityGroup`, `HostLogGroup`,
`HostTemplate` and `HostFleet`, named `ytimesy-workspace-host` (log group
`/ytimesy/workspace-host`) and tagged `ytimesy=workspace-host`.

Plan (read-only) and, with the owner's go, deploy:

```bash
YTIMESY_WORKSPACE_HOST_EDGE_URL=https://edge.ytimesy.com \
  node --import tsx scripts/infra.ts plan aws-hosts --stage production
```

The plan on 2026-11-29 passed the guard: 6 creates, no adoption, no
replacement or deletion. Deployed the same day with exactly those 6 creates
(the plan was re-run right before the apply and matched). After the apply:
the group is min 0, desired 0, max 10, with no instances; production has no
EC2 placement or host settings (the placement code is only on the
`ytimesy/workspace-overflow` branch). The launch template holds placeholder
values: the bundle URL is the planned edge route `/host/v1/bundle` (not built
yet) and the public key's private half was discarded, so a host started from
this template could not serve the edge; the deploy that switches hosts on
replaces both. The turn box stack (`aws`) still cannot adopt its
profile, security group and group (Alchemy adopts only its own tagged security
groups, and looks the others up by generated names without prior state); the
guard refuses that plan, and the turn boxes stay as they are.

- **Instances.** Spot `m6i.4xlarge` (x86), set through the plain launch
  template: one-time requests, terminated on interruption. The root disk is
  200 GiB gp3 and IMDSv2 is required. The group runs 0 to 10 hosts and sets
  no `desiredCapacity` (it is created at 0), so a scaler owns the count.
- **Role.** `ytimesy-workspace-host`, not `ytimesy-box`: a workspace host
  must never carry the turn box identity. Its only policy is
  `CloudWatchAgentServerPolicy`.
- **Network.** The security group has no inbound rules and the default
  outbound rule.
- **User data.** `infra/workspace-host/user-data.sh`, filled in by
  `src/workspace-host-user-data.ts` (16 KB cap, like the turn box): its only
  value is `__WORKSPACE_HOST_EDGE_URL__`; the rest is code, the turn box's
  `infra/turn-box/sigv4.mjs` and `infra/workspace-host/enroll.mjs`. No key,
  token or download link is baked in.
- **Settings.** The stack needs `YTIMESY_WORKSPACE_HOST_EDGE_URL` (the
  edge's https origin; not a secret). It replaces the earlier bundle URL and
  public key settings, so the next deploy of this stack replaces the
  placeholder user data (a new launch template version, still at 0 hosts).
- **Missing permissions.** Any AWS deploy needs the permissions listed
  above. Creating this fleet also needs:
  - `iam:CreateRole` and `iam:CreateInstanceProfile`;
  - `iam:PassRole` on `role/ytimesy-workspace-host`;
  - `logs:CreateLogGroup`;
  - `ec2:CreateSecurityGroup` and `ec2:CreateLaunchTemplate`;
  - `autoscaling:CreateAutoScalingGroup`;
  - and, for spot, the `AWSServiceRoleForEC2Spot` service-linked role (or
    `iam:CreateServiceLinkedRole` to create it).
- **Mixed instance types.** Several spot types for capacity would need a
  third local patch: an `InstancesDistribution` pass-through on
  `AutoScalingGroup`, plus capacity rebalance. AWS refuses spot market
  options inside a mixed instances policy, so `instanceRequirements` stays
  unset until then.
- **Edge connection (built on `ytimesy/workspace-overflow`, not deployed).**
  On every agent start, `enroll.mjs` (root, `ExecStartPre`) signs an STS
  GetCallerIdentity request with the instance role's IMDSv2 keys under the
  audience `ytimesy-workspace-host-edge` and POSTs it to `/host/v1/enroll`.
  The edge (`src/server/edge/workspace-host-worker.ts`) has STS confirm the
  signer is `assumed-role/ytimesy-workspace-host/<instance>` in the account
  (`YTIMESY_WORKSPACE_HOST_AWS_ACCOUNT_ID`, default
  `TURN_BOX_AWS_ACCOUNT_ID`), refuses a signature used before
  (`workspace_host_enrollment`), and claims a slot in `workspace_host`: the
  instance's own live one, else the lowest free one (a slot is free when
  its host has not been seen for 2 minutes), else 503. It answers
  `{hostId, slot, hostname, tunnelToken, edgePublicKey, bundleUrl,
  heartbeatUrl, grant}`. The host writes the public key, the grant and the
  tunnel token to root-only files (0600; systemd reads them), installs
  `cloudflared` from Cloudflare's apt repository and runs it as
  `workspace-host-tunnel.service`, downloads the agent from
  `GET /host/v1/bundle` (a five-minute R2 link and its sha256, published by
  `scripts/publish-workspace-host.ts`), and the agent listens on
  127.0.0.1:8443 only and sends `POST /host/v1/heartbeat` every 15 s
  (capacity, free slots, version; a refused heartbeat makes it exit and
  enroll again). The grant is `ytwh1.…`, a different prefix and key from
  every turn box token; the box enrollment refuses the host role and
  audience, and this one the box's.
- **Edge key.** The key that signs host requests and grants is derived from
  `BETTER_AUTH_SECRET` with HKDF-SHA256 under the label
  `workspace-host-v1` (`src/domain/workspace-host-key.ts`); an explicit
  `YTIMESY_WORKSPACE_HOST_SIGNING_KEY` still wins. No new secret.
- **Host discovery.** With `YTIMESY_WORKSPACE_HOSTS_FROM_DATABASE=1` the EC2
  client's hosts are the live enrolled ones (heartbeat in the last 2
  minutes, not revoked; read at most every 10 s per isolate). Otherwise
  the fixed `YTIMESY_EC2_WORKSPACE_HOSTS` list (tests, development).
- **Do not enable the tunnels yet: slot reuse is not fenced.** Releasing a
  slot in `workspace_host` does not rotate the Cloudflare connector token or
  disconnect the old connector, so a former host could stay attached to a
  reassigned hostname. Rotate the slot's tunnel secret when a slot is
  reassigned first (the security review of the enrollment code, 2026-11-29).
- **Tunnels (Cloudflare stack, off by default).** With
  `YTIMESY_WORKSPACE_HOST_TUNNELS=true`, `cloudflare.run.ts` adds 10
  Tunnels `ytimesy-workspace-host-<stage>-<n>` (one per slot, the fleet's
  `maxSize`), each with ingress `host-<n>.ws.ytimesy.com` (development:
  `host-<n>.ws-dev.ytimesy.com`) to `https://localhost:8443` with
  `noTLSVerify` (the agent's self-signed certificate; the edge signs every
  request and the agent checks it), a proxied CNAME to
  `<tunnel id>.cfargotunnel.com` for each, and an account API token with
  only `Cloudflare Tunnel Read`. The edge gets `WORKSPACE_HOST_TUNNELS`
  (slot, tunnel id, hostname) and `WORKSPACE_HOST_TUNNEL_API_TOKEN`, and
  reads a slot's connector token at enrollment. Alchemy's `ReadTunnel`
  binding needs the Alchemy Worker runtime, which the edge (uploaded
  pre-built) does not have, so the stack makes the same scoped token
  itself. All of these are `RemovalPolicy.protect()`. Without the switch the
  edge answers 404 on `/host/v1`.
- **Open before switching on.** `host-<n>.ws.ytimesy.com` is two levels
  below the zone, which Cloudflare's free Universal SSL certificate does
  not cover: it needs an Advanced Certificate (or Total TLS) for
  `*.ws.ytimesy.com` and `*.ws-dev.ytimesy.com`. Creating an account API
  token needs `API Tokens Write` on the deploy token. Run the
  `workspace_host` migration before the edge serves `/host/v1`.

### Deploy key policy for the host pool (to attach; not attached yet)

The smallest policy that lets `scripts/infra.ts plan|deploy aws` read the
turn box chain (the plan stops at `iam:GetRole` today) and create the
workspace host chain. IAM is limited to the two role and instance-profile
names, `iam:PassRole` only to EC2, and the one policy the roles use. Logs,
alarms and Auto Scaling groups are limited by name and `us-east-1`.
EC2 creates are limited to `us-east-1`, because security groups and launch
templates have no name in their ARN at creation. There are no `Delete*`
actions: the stack protects these resources, and the plan guard refuses
deletions anyway. Account ids are `*` in the ARNs; the policy lives in one
account.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ReadAndManageTheTwoFleetRoles",
      "Effect": "Allow",
      "Action": [
        "iam:GetRole", "iam:CreateRole", "iam:UpdateRole", "iam:UpdateAssumeRolePolicy",
        "iam:ListAttachedRolePolicies", "iam:ListRolePolicies", "iam:GetRolePolicy",
        "iam:ListRoleTags", "iam:TagRole", "iam:UntagRole"
      ],
      "Resource": [
        "arn:aws:iam::*:role/ytimesy-box",
        "arn:aws:iam::*:role/ytimesy-workspace-host"
      ]
    },
    {
      "Sid": "OnlyTheCloudWatchAgentPolicyOnThoseRoles",
      "Effect": "Allow",
      "Action": ["iam:AttachRolePolicy", "iam:DetachRolePolicy"],
      "Resource": [
        "arn:aws:iam::*:role/ytimesy-box",
        "arn:aws:iam::*:role/ytimesy-workspace-host"
      ],
      "Condition": { "ArnEquals": { "iam:PolicyARN": "arn:aws:iam::aws:policy/CloudWatchAgentServerPolicy" } }
    },
    {
      "Sid": "TheTwoInstanceProfiles",
      "Effect": "Allow",
      "Action": [
        "iam:GetInstanceProfile", "iam:CreateInstanceProfile", "iam:AddRoleToInstanceProfile",
        "iam:ListInstanceProfileTags", "iam:TagInstanceProfile"
      ],
      "Resource": [
        "arn:aws:iam::*:instance-profile/ytimesy-box",
        "arn:aws:iam::*:instance-profile/ytimesy-workspace-host"
      ]
    },
    {
      "Sid": "PassTheRolesOnlyToEc2",
      "Effect": "Allow",
      "Action": "iam:PassRole",
      "Resource": [
        "arn:aws:iam::*:role/ytimesy-box",
        "arn:aws:iam::*:role/ytimesy-workspace-host"
      ],
      "Condition": { "StringEquals": { "iam:PassedToService": "ec2.amazonaws.com" } }
    },
    {
      "Sid": "SpotServiceLinkedRoleOnce",
      "Effect": "Allow",
      "Action": "iam:CreateServiceLinkedRole",
      "Resource": "arn:aws:iam::*:role/aws-service-role/spot.amazonaws.com/AWSServiceRoleForEC2Spot",
      "Condition": { "StringEquals": { "iam:AWSServiceName": "spot.amazonaws.com" } }
    },
    {
      "Sid": "LogGroupsUnderYtimesy",
      "Effect": "Allow",
      "Action": ["logs:CreateLogGroup", "logs:PutRetentionPolicy", "logs:TagResource", "logs:ListTagsForResource"],
      "Resource": "arn:aws:logs:us-east-1:*:log-group:/ytimesy/*"
    },
    {
      "Sid": "TurnBoxAlarms",
      "Effect": "Allow",
      "Action": ["cloudwatch:PutMetricAlarm", "cloudwatch:TagResource", "cloudwatch:ListTagsForResource"],
      "Resource": "arn:aws:cloudwatch:us-east-1:*:alarm:ytimesy-*"
    },
    {
      "Sid": "FleetGroupsByName",
      "Effect": "Allow",
      "Action": [
        "autoscaling:CreateAutoScalingGroup", "autoscaling:UpdateAutoScalingGroup",
        "autoscaling:CreateOrUpdateTags", "autoscaling:PutScalingPolicy"
      ],
      "Resource": [
        "arn:aws:autoscaling:us-east-1:*:autoScalingGroup:*:autoScalingGroupName/ytimesy-turn-box",
        "arn:aws:autoscaling:us-east-1:*:autoScalingGroup:*:autoScalingGroupName/ytimesy-workspace-host"
      ]
    },
    {
      "Sid": "SecurityGroupsAndLaunchTemplatesInUsEast1",
      "Effect": "Allow",
      "Action": [
        "ec2:CreateSecurityGroup", "ec2:CreateLaunchTemplate", "ec2:CreateLaunchTemplateVersion",
        "ec2:ModifyLaunchTemplate", "ec2:RunInstances", "ec2:CreateTags"
      ],
      "Resource": "*",
      "Condition": { "StringEquals": { "aws:RequestedRegion": "us-east-1" } }
    },
    {
      "Sid": "ReadOnlyLookups",
      "Effect": "Allow",
      "Action": [
        "ec2:DescribeVpcs", "ec2:DescribeSubnets", "ec2:DescribeSecurityGroups", "ec2:DescribeImages",
        "ec2:DescribeLaunchTemplates", "ec2:DescribeLaunchTemplateVersions", "ec2:DescribeInstances", "ec2:DescribeTags",
        "autoscaling:DescribeAutoScalingGroups", "autoscaling:DescribeScalingActivities",
        "autoscaling:DescribePolicies", "autoscaling:DescribeTags",
        "logs:DescribeLogGroups", "cloudwatch:DescribeAlarms"
      ],
      "Resource": "*"
    }
  ]
}
```

**Where:** AWS console → IAM → Users → `ytimesy-box` → Permissions → Add
permissions → Create inline policy → JSON → paste → name it
`ytimesy-iac-host-pool` → Create policy.

## Effect 4 in the app (2026-11-24)

The app moved from Effect 3.22 to 4.1.5. What changed, for the next reader:

- Renames: `Effect.either` is `Effect.result` (`Result`, with `_tag`
  `Success` or `Failure` and fields `success` and `failure`, replaces
  `Either` with `Left` and `Right`); `catchAll` is `catch`; `catchAllCause`
  is `catchCause`; `tapErrorCause` is `tapCause`; `Context.Tag` is
  `Context.Service<Self, Shape>()("key")`; `Schedule.intersect(recurs(n),
  spaced(d))` is `retry({ schedule: spaced(d), times: n })`.
- `Effect.runPromise` rejects with the failure itself (the squashed cause),
  no longer a `FiberFailure` wrapper. `readableServerError` reads a bare
  `Response`.
- `Effect.tryPromise(fn)` without `catch` fails with `UnknownError` (the
  original is its `cause`, not `error`), and its default text is "An error
  occurred in Effect.tryPromise". `failure-message.ts` and
  `subagent-start.ts` accept both texts, because stored failures can carry
  the old one.
- `@rigkit/*` (only `tests/rigkit-engine.test.ts`) keeps its own Effect 3
  through its own dependency; nothing passes Effect values across.
