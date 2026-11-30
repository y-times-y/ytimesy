# Workspace host agent

A small Node 22 program that runs on an EC2 spot host and
serves the edge one Docker container per workspace: the EC2 side of the
machine-provider interface in `docs/workspace-capacity-design.md` §2. It holds
no production secrets, only the edge's Ed25519 public key and its slot's
tunnel token and grant, all learned by enrolling. Git tokens arrive per
request, are used for one clone or push, and stay in memory.

| File | What it is |
|---|---|
| `server.mjs` | HTTP(S) server, request signatures, spot-notice and SIGTERM shutdown |
| `workspaces.mjs` | Docker operations (argv only, never a shell string with user input), id and path validation |
| `Dockerfile` | `ytimesy-workspace:base`: `WORKSPACE_HOST_IMAGE` (default `ubuntu:24.04`) plus git, curl, sudo, Node 22 and user `agent` |
| `user-data.sh` | cloud-init for an Ubuntu 24.04 host: Docker, gVisor `runsc`, Node 22, the agent as a systemd service on 127.0.0.1:8443 with self-signed TLS, `enroll.mjs` before it |
| `enroll.mjs` | boot-time enrollment (root): instance identity to the edge, the slot's tunnel (`cloudflared`), the agent download |
| `enroll.test.mjs` | enrollment against a fake IMDS and a fake edge |
| `server.test.mjs` | unit tests (docker mocked) |
| `integration.test.mjs` | against the local Docker, only with `WORKSPACE_HOST_INTEGRATION=1` |

## Protocol: workspace host v1

**Signing.** Every request, `/health` included, is signed like the Claude
runner box's (`infra/claude-runner-box/server.mjs`, edge side
`runnerRequestHeaders` in `src/server/adapters/claude-runner-box.ts`):

- `x-ytimesy-delivery-expires`: unix ms; refused when past, or more than
  5 minutes (+30 s clock skew) ahead.
- `x-ytimesy-runner-nonce`: 32 hex characters, single use; kept until its
  expiry and refused on reuse.
- `x-ytimesy-runner-signature-ed25519`: Ed25519 signature (base64url, as the
  edge makes it; padded base64 also accepted) over
  `runnerSignedMaterial(method, target, expires, nonce, body)` =
  `METHOD\nTARGET\nEXPIRES\nsha256hex(body)\nNONCE`, TARGET being the path
  with query.

The host verifies with `WORKSPACE_HOST_PUBLIC_KEY` (base64 SPKI DER), which
an enrolled host gets from the edge. Bodies
and answers are JSON; errors are `{error}` with a 4xx or 5xx status (403 for
any signature problem, 400 for invalid input, 404 for an unknown workspace,
503 `host full`).

| Request | Answer |
|---|---|
| `GET /health` | `{ok:true, version, workspaces, capacity, freeSlots, runtime:"runsc"\|"runc"}` |
| `POST /v1/workspaces` `{id, cpu, memoryMiB, diskMiB, image?, checkout?:{url, ref, token?, wipRef?}}` | 201 `{id, state:"running"}`; idempotent per id |
| `GET /v1/workspaces/:id` | `{id, state:"running"\|"paused"\|"missing", cpu, memoryMiB}` |
| `POST /v1/workspaces/:id/exec` `{command, cwd?, timeoutMs?(≤900000, default 120000), env?}` | `{stdout, stderr, exitCode:number\|null, timedOut, truncated}` |
| `POST /v1/workspaces/:id/read` `{path}` | `{base64:string\|null}` (null when missing) |
| `POST /v1/workspaces/:id/write` `{path, base64, mode?}` | `{ok:true}` (parent dirs created) |
| `POST /v1/workspaces/:id/checkpoint` `{remote, ref, token?, message?}` | `{commit:string\|null, pushed}` |
| `POST /v1/workspaces/:id/pause` / `resume` | `{state:"paused"}` / `{state:"running"}` |
| `POST /v1/workspaces/:id/fork` `{newId}` | 201 `{id:newId, state:"running"}` |
| `DELETE /v1/workspaces/:id` | `{ok:true}` (idempotent) |

**Semantics worth knowing.**

- ids match `^[a-z0-9-]{8,64}$`; the container is `ytimesy-ws-<id>`, and
  its limits are kept in its labels.
- Containers run with `--runtime=runsc` when Docker has it, else `runc`, and
  with `--cpus`, `--memory` (swap equal to memory, so no extra swap),
  `--pids-limit`, `--init` and `--restart=unless-stopped`. `diskMiB` becomes
  `--storage-opt size=` only with `WORKSPACE_HOST_DISK_QUOTA=1`; that needs
  overlay2 on XFS with `pquota`, otherwise it is only recorded.
- Commands run as `agent` (passwordless sudo) via `bash -lc command` in
  `/workspace` or `cwd`. A missing `cwd` is a failed command (exit 1), not an
  error. `timeout` runs inside the container, so a timed-out command is
  killed there, and the answer has `timedOut:true, exitCode:null`. stdout and
  stderr are capped at 8 MiB each (`truncated`).
- `env` values and git tokens reach the container on stdin, never in argv.
  Tokens go in as a one-command `http.extraHeader` (`GIT_CONFIG_*`), so they
  are never written to `.git/config` or to disk.
- Paths must resolve inside `/workspace`. Reads and writes run as `agent`.
  Files are capped at 32 MiB.
- `checkout.url` and `remote` must be `https://` or `file:///`; refs may not
  start with `-` or contain `..`. `checkout.ref` can be a branch (checked out
  as a local branch tracking `origin`), a tag or a commit (detached).
  `wipRef` is fetched and its tree restored onto the work tree; HEAD and the
  index stay on `ref`.
- The checkout is made as `agent`, which owns `/workspace`. It adds
  `/workspace` to the agent's `safe.directory`, and sets the local
  `user.name`/`user.email` to `ytimesy-agent[bot]` when none is set. It
  records `refs/ytimesy/base` at the checked-out commit. `origin` stays the
  URL given. Each turn, the edge names the signed-in user and installs the
  managed hooks there. Each agent step points the agent's `~/.gitconfig` at
  the edge's git proxy grant, as on a Freestyle machine. The edge's turn
  works in this checkout and does not clone the repository again.
- Checkpoint copies the user's index to a scratch index, runs `git add -A`
  (so ignored files stay out), writes a tree and, when it differs from HEAD's,
  commits it with HEAD as its parent and force-pushes it to `ref`. The
  user's branch, HEAD and index do not move. The author is the workspace's
  git identity, or `ytimesy-agent[bot]` when it has none. When the push
  fails the answer is `{commit, pushed:false}`.
- Exec, read, write and checkpoint resume a paused (or stopped) workspace
  first.
- Fork is `docker commit --pause=true` into `ytimesy-workspace-fork:<newId>`
  plus a new container with the parent's limits; processes are not copied.
  Deleting the fork removes that image too.
- Capacity is `floor(host memory × 2 / 8 GiB)` (a default 2 vCPU, 8 GiB
  workspace at 2:1 overcommit), or `WORKSPACE_HOST_CAPACITY`. Paused
  workspaces count, and so do ones still being created.
- Shutdown (SIGTERM, or a spot interruption notice polled every 5 s through
  IMDSv2, and only when IMDS answers at start) stops the listener,
  checkpoints every workspace that had a checkpoint call (last remote, ref
  and token, held in memory only), then exits.

## Run locally

Needs Docker and Node 22 or newer. The first start builds
`ytimesy-workspace:base` (about 1 minute).

```sh
# a throwaway key pair: the private half signs, the agent gets the public half
node -e 'const {generateKeyPairSync}=require("node:crypto");const k=generateKeyPairSync("ed25519");console.log(k.publicKey.export({format:"der",type:"spki"}).toString("base64"));console.error(k.privateKey.export({format:"der",type:"pkcs8"}).toString("base64"))'
WORKSPACE_HOST_PUBLIC_KEY=<public> PORT=8443 node infra/workspace-host/server.mjs
```

Without `WORKSPACE_HOST_TLS_CERT` and `WORKSPACE_HOST_TLS_KEY` it serves
plain HTTP on 127.0.0.1 only (`WORKSPACE_HOST_LISTEN` overrides). With them
it serves HTTPS on 0.0.0.0.

```sh
node --test infra/workspace-host/server.test.mjs
WORKSPACE_HOST_INTEGRATION=1 node --test infra/workspace-host/integration.test.mjs
```

The integration test makes two workspaces from
`https://github.com/octocat/Hello-World` and deletes them afterwards. It
keeps the base image. It checkpoints to a bare repo inside the workspace
(`file:///tmp/checkpoint-remote.git`), because the push runs in the
container.

## On EC2: enrollment

`user-data.sh` is the cloud-init script. Its only value is the edge URL;
it embeds `enroll.mjs` and the turn box's `infra/turn-box/sigv4.mjs`. Each
time the agent's unit starts, `enroll.mjs` runs as root first:

1. It signs an STS GetCallerIdentity request with the instance role's
   IMDSv2 credentials, audience `ytimesy-workspace-host-edge` (never the
   turn box's), and POSTs the signature headers to `/host/v1/enroll`. It
   retries while the edge answers 503 (all slots held).
2. The answer: `{hostId, slot, hostname, tunnelToken, edgePublicKey,
   bundleUrl, heartbeatUrl, grant}`. Links must be on the edge's origin, so
   the grant goes nowhere else.
3. `GET /host/v1/bundle` with `authorization: Bearer <grant>` gives
   `{url, sha256, version}`; the archive is checked and unpacked into
   `/opt/ytimesy`.
4. Root-only files (0600): `/etc/workspace-host/agent.env` (public key,
   grant, heartbeat URL, `WORKSPACE_HOST_LISTEN=127.0.0.1`),
   `/etc/workspace-host/tunnel.env` (`TUNNEL_TOKEN`),
   `/etc/workspace-host/edge-public-key`.
5. `cloudflared` from Cloudflare's apt repository, run as
   `workspace-host-tunnel.service` (restarted only when the token changed).

The agent then sends `POST /host/v1/heartbeat` every 15 s with the grant and
`{capacity, freeSlots, version}`, and keeps a renewed grant from the answer.
A 401 or 403 (the slot went to another host after 2 minutes of silence, or
the host was revoked) makes it exit; systemd restarts it and it enrolls
again. Workspaces keep running in Docker meanwhile.

The bundle is published by `scripts/publish-workspace-host.ts` (`--dry-run`
builds it and prints what it would upload): a `.tar.gz` of
`infra/workspace-host/`, `infra/claude-runner-box/server.mjs` and
`node_modules/ws` (the lockfile's pinned version; the PTY and proxy
WebSockets use it) with their paths kept (the agent imports the runner box's
signing helpers), without tests, the benchmark and `enroll.mjs`.

`-h` follows pnpm’s symlink so the extracted archive has the actual `ws`
package. The host does not install packages at boot.

gVisor is registered with `--overlay2=none`, so container writes land in
Docker's overlay and `docker commit` (fork) sees them. A DOCKER-USER rule
stops containers from reaching the instance metadata service. Also set the
launch template's IMDS hop limit to 1.
