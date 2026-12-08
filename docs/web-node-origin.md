# Web app as a plain Node server (the AWS origin)

Part of docs/aws-origin-plan.md (slice 4, branch plan/aws-origin) and
docs/scale-100-power-users.md: the web app's requests and CPU run on a small
Node process behind a Cloudflare Tunnel, so no Worker is invoked or billed. The
Worker build (`wrangler.web.jsonc`, `src/server.ts`) is unchanged and stays.

## Build and run

```
pnpm install --frozen-lockfile
pnpm build:node            # YTIMESY_TARGET=node vite build, then scripts/build-node-output.ts
node --env-file-if-exists=.env .output/server/index.mjs     # or: pnpm start:node
```

`.output/public` is the built client, `.output/server/app` the server bundle
(TanStack Start server entry `src/server-node.ts`), `.output/server/index.mjs`
the launcher. The bundle imports npm packages from `node_modules`: run it in the
checkout or beside a `pnpm install --prod` of the same lockfile. `pnpm build`
(no target) is still the plain Vite build; `YTIMESY_TARGET=cloudflare` is still
the Worker. `build:node` writes `dist/` first, so do not run it between a
Worker build and its deploy in the same checkout.

## Environment

The app's own variables are unchanged (APP_URL, BETTER_AUTH_SECRET,
GITHUB_*, TOKEN_VAULT_KEY, POSTHOG_*, YTIMESY_*_URL for the edge, ...), plus:

| Variable | Meaning |
|---|---|
| `DATABASE_URL` | Postgres (the Supabase pooler), must carry `sslmode=verify-full` |
| `DATABASE_SSL_CA` | The pooler's CA certificate (PEM). The process pool now honors it, as request scopes do. Do not set `YTIMESY_DATABASE_VIA_HYPERDRIVE` on the origin |
| `DATABASE_POOL_MAX` | Pool size, 1 to 20 (default 2). Size it for the pooler's limits (plan risk R1) |
| `PORT`, `HOST` | Listen address (default 3000, 0.0.0.0) |
| `YTIMESY_PUBLIC_DIR` | Client files; the launcher sets `.output/public` |
| `YTIMESY_ORIGIN_SHIM_URL`, `YTIMESY_ORIGIN_SIGNING_SECRET` | The edge Worker's Durable Object shim (below); secret 32+ characters, shared with the Worker |
| `YTIMESY_ORIGIN_CRON=1` | This node takes part in the minute-cron election (needs the shim) |
| `YTIMESY_SHUTDOWN_GRACE_MS` | Shutdown wait for requests and background work (default 10000) |
| `R2_*` | Checkpoint bucket over the S3 API (already so) |
| `AUTH_EMAIL_FROM` | Sender address. With the shim settings above, auth email and owner alerts go out through the edge Worker's `send_email` binding (signed `POST /do/v1/email/auth/send`, no token on the origin) |
| `CLOUDFLARE_EMAIL_ACCOUNT_ID`, `CLOUDFLARE_EMAIL_API_TOKEN` | Optional: auth email straight over the REST API instead (wins over the shim route) |
| `YTIMESY_CODEX_TUNNEL_URL` and signing key | Codex egress proxy, called directly |

Cloudflare side: Tunnel public hostname `ytimesy.com` to `http://localhost:PORT`
(WebSockets work through it), a Cache Rule caching `/assets/*` and
`/thread-art/*` at the edge, and the "Add visitor location headers" managed
transform (so `cf-ipcountry` and `cf-region-code` reach the origin; the
origin turns them into `request.cf`, which the privacy-region logic reads).
`/healthz` answers 200 `{status, build}`, and 503 `draining` during shutdown.

## What replaced each Worker binding

| Worker | Node origin |
|---|---|
| `HYPERDRIVE`, per-request `withDatabaseScope` | `database()` process-wide `pg.Pool` from `DATABASE_URL` (already the non-Worker path); no per-request scope |
| `CODEX_EGRESS` VPC binding | `codexTunnelFetch` directly to the AWS egress proxy; `cloudflare:sockets` is mapped at build time to `src/server/node/cloudflare-sockets.ts` (`node:net`) by the `nodeTarget` plugin in vite.config.ts |
| `EXECUTOR` service binding | `executorFetch` falls back to plain `fetch` to the configured edge URL (one Worker request per call) |
| `EMAIL` `send_email` | the edge Worker's binding through the shim (`email/auth/send`, at most 60 a minute per isolate, sender fixed to `AUTH_EMAIL_FROM`); REST (`sendWithCloudflare`) when the token settings exist |
| `ARTIFACTS` (memory repos) | `artifactsOverShim`: signed calls `artifacts/<repo>/<method>` to the edge Worker |
| R2 | S3 API (already so) |
| Workers AI | not on the web path |
| `waitUntil`, `startAfterResponse` | `TaskRunner` (src/server/node/tasks.ts): work is tracked, errors swallowed as before, a task older than 15 min is logged, shutdown drains it |
| `WebSocketPair` sockets | `ws` upgrade in `http-server.ts`; the hub (`/api/user/live`) and live-progress (`/api/agent/live`) handlers are the Worker's own code with a deferred socket (`upgrade.ts`); terminal and desktop run on the `ws` socket directly |
| `request.cf` | built from `cf-ipcountry` / `cf-region-code` |
| Minute cron | `startMinuteCron` (cron.ts): every node ticks, the first to insert the minute's `background_job` row (kind `cron-tick`, state `done`, id derived from the minute) wins and calls the edge's `cron/minute/tick`; the winner also runs `deleteExpiredJobs` hourly |
| Assets binding | `.output/public` with `public/_headers` rules: `/assets/*` immutable for a year, `/thread-art/*` a week, else an hour; ETag and 304 |
| Placement | the origin sits in us-east-2 beside the database |

## Durable Object shim contract (client: src/server/node/do-client.ts)

```
POST {YTIMESY_ORIGIN_SHIM_URL}/do/v1/<class>/<id>/<method>
content-type: application/json
x-ytimesy-origin-timestamp: <epoch ms>
x-ytimesy-origin-nonce: <random, one use>
x-ytimesy-origin-signature: v1=<hex HMAC-SHA256(secret, material)>
body: JSON argument ({} when none)
```

`material` is `v1`, timestamp, nonce, method, URL path (not decoded, no query)
and the hex SHA-256 of the exact body, joined by newlines (`originSignatureMaterial`).
The Worker verifies with `verifyOriginCall` from `src/server/node/origin-signature.ts`
(Web Crypto only; refuses a timestamp more than 60 s off; it should remember
nonces for that window). 200 answers the method's JSON result; any other status
answers `{ "error": string, "code"?: string }`. `<class>` is a Durable Object
class (`ModelConversation`, `UserHub`, `YSquaredCrew`, `ProjectEnvironment`) or
a pseudo class: `email` (`auth/send`, body `{ to, subject, text, html }`), `cron` (`minute/tick`, body `{ minute, scheduledTime }`: what the
Worker's `scheduled` does) and `artifacts` (id = repo name, or `namespace` for
`create` and `delete`; `readBlob` answers `{ base64, type } | null`). `<id>` is
the Durable Object name, URL-encoded. 404 unless the Worker has the secret.

## Tests

- `tests/node-origin.test.ts` builds the origin, starts PGlite behind a socket
  server (`@electric-sql/pglite-socket`, a new devDependency) with every
  migration applied, runs `node .output/server/index.mjs` as a child process and
  checks: `/healthz`, SSR of `/`, cache headers and path-escape refusal, `/api/version`
  and `/api/identity/providers`, a server function (`readPrivacyRegionFn`, with `cf-ipcountry`),
  the session cookie (read, sign out, row gone), the hub socket (refusals, upgrade, first message),
  and SIGTERM (sockets get 1001, exit code 0).
  `YTIMESY_NODE_ORIGIN_PREBUILT=1` skips the build.
- `tests/node-origin-imports.test.ts`: no `cloudflare:workers` reachable from `src/server-node.ts`
  (static import walk, with the chain on failure) and none in a built `.output`.
- `src/server/node/node-origin.test.ts`: signature, shim client, artifacts shim, task runner, cron, deferred socket.

## Not done / open

- Not run on AWS, not load-tested; CPU per request on Node is unmeasured.
- The Worker side of the shim (`/do/v1/...`, including `cron/minute/tick`) is another agent's work. Until
  it exists the origin cannot start turns or run the cron; web pages, auth and the hub work without it
  (turn starts still go to the edge through `executorFetch`, as from the Worker).
- Live-progress and terminal/desktop sockets share the hub's upgrade path but are not covered by a
  booted test (they need a chat and a VM). Hub and live-progress viewer caps are per process, not per fleet.
- `/api/user/live` serves one Postgres poll per open socket from the origin's pool: size the pool.
- Rate limiting and `cf-connecting-ip` trust: the origin must be reachable only through the tunnel.
- No graceful hand-off of box sockets (this slice does not carry them).
- `database()` honoring `DATABASE_SSL_CA` is a behavior change on the Worker's non-scoped path only (it was ignored before).
