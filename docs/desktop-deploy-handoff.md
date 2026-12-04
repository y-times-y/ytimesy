# Desktop app: production deploy handoff

For the session that holds the production project secrets (`PRODUCTION_ENV_FILE`, `CLOUDFLARE_DEPLOY_TOKEN`, and the live turn-box key pair forwarded by `deploy-production-from-secret.ts`). Written 2026-12-02 (Pacific). The owner chose this route: the desktop branch is prepared elsewhere and this session runs the production steps. Related: [desktop-go-live-runbook.md](desktop-go-live-runbook.md), [desktop-launch-checklist.md](desktop-launch-checklist.md).

## Rules that must hold

- **Never generate a new box key pair.** The pair was rotated on 2026-12-02 (the AWS origin holds the same one). A new pair breaks the running turn boxes. Deploy with `deploy-production-from-secret.ts` so the live pair is forwarded to both Workers.
- Deploy only from a clean detached checkout equal to `origin/main`; one deploy at a time; `YTIMESY_GO_LIVE=1` is set by that script. Every production deploy must run with `YTIMESY_WORKSPACE_HOST_TUNNELS=true` or the infra plan guard refuses (it would delete the workspace host routes). A deploy resets the per-user machine ceiling to its default (40); the production session raised it to 150 for an AWS-origin rehearsal and wants it reset. The production session asks to be told before the deploy starts (it also has an AWS-origin DNS switch rehearsal it will not start while this deploy is in flight).
- `YTIMESY_LOCAL_FIRST` stays UNSET in production (the local-first store and its server changes are behind it; phases still in progress).
- The first-word long poll is gone (phase 4 removed `POST /box/v1/device/wait`): computers hold one standing connection to a `DeviceHub` Durable Object (a new Durable Object class, wrangler migration v6, binding `DEVICE_HUBS` on the edge executor). The deploy therefore ships a Durable Object migration; check the infra plan shows it as an addition only. Desktop apps older than this release keep working over HTTP.

## Before the deploy (done in the desktop session, repeated here as a checklist)

1. The desktop branch (`desktop-try`) is pushed and merged to `main` through normal review, with `origin/main` merged in last. Gate on that commit: `YTIMESY_TARGET=cloudflare pnpm build`, `pnpm check:bundle`, `pnpm check:first-paint` (8 ok), targeted tests (known unrelated failures: `environment-settings.test.tsx`, `tool-mapping.test.ts` compacting, many `src/server/adapters` tests on a Mac, the Y² matrix test).
2. `ls supabase/migrations | cut -c1-14 | sort | uniq -d` prints nothing.

## Migrations (production: the OWNER runs them himself in his own terminal; the production session is not allowed to)

Production's pending list at the time of writing (dry run read-only): `20261121200000_local_devices.sql`, `20261130110000_local_device_capabilities.sql`, `20261201090000_chat_device_adopt_branch.sql`, `20261202120000_y_squared_per_computer.sql`, `20261202130000_local_device_remote_starts.sql`, `20261203020000_local_first_hub.sql` and `20261203030000_content_home.sql` (adds `content_home` and triggers that refuse content writes for a device chat; additive, inert while `YTIMESY_LOCAL_FIRST` is unset; apply with the others). The first (inbox table, `local_device.public_key`, `remote_reads`, `hub_connected`: additive), plus any later files that land with the branch (check with a dry run).

```sh
MIGRATION_DATABASE_URL=<production url> pnpm db:migrate                       # dry run
MIGRATION_DATABASE_URL=<production url> pnpm db:migrate --apply --only <file> # one at a time
```

Apply the first three and `...130000` early (additive). Apply `20261202120000_y_squared_per_computer.sql` IMMEDIATELY BEFORE the deploy: it drops the old one-Y²-per-project index that the live Worker's `ensureYSquaredChat` names in its `on conflict` clause, so creating a project's first Y² fails until the new code is up (projects that already have a Y² are unaffected).

## Production now serves ytimesy.com from the AWS origin (2026-12-03, from the production session)

- The web Worker no longer holds `ytimesy.com`: a CNAME to the origin tunnel does. The deploy detects this from Cloudflare DNS and then: (1) refuses to start unless `YTIMESY_ORIGIN_PUBLISH=1` and AWS credentials (`AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`) are in the environment; (2) publishes the origin with the same build before the smoke check; (3) rolls the origin back together with the Workers if the smoke check fails.
- Every deploy still needs `YTIMESY_WORKSPACE_HOST_TUNNELS=true` and a clean detached checkout equal to `origin/main`.
- **Do not re-add a custom-domain route for `ytimesy.com` to `wrangler.web.jsonc`** (a deploy would take the domain back from the origin). The desktop branch's merge with main keeps main's "No route" comment; keep it so.
- Desktop code that needs the web app's routes now ships through the origin release, so **the desktop branch must be merged to `main` before the deploy window**.
- The production session runs the deploy only when the owner gives the go in its own session, and asks to be told before the deploy starts.

## Settings

- `YTIMESY_LOCAL_DEVICES=<the owner's production user id>` on both Workers (the owner will send the id; do not commit it).
- The box key pair and `YTIMESY_BOX_TURN_USERS` etc. are forwarded by the deploy script from the project secrets (main #130); verify after the deploy that both Workers still hold the same pair and that turn boxes still authenticate.
- Diagnostics (Cloudflare D1 and R2) is staged config only: do NOT run its infra changes in this deploy unless the owner asks (`scripts/infra.ts plan` first; see [diagnostics.md](diagnostics.md)).

## Deploy

```sh
node --import tsx scripts/deploy-production-from-secret.ts --preflight-only
node --import tsx scripts/deploy-production-from-secret.ts --confirm-production
```

Rollback: the script rolls both Workers back if its smoke check fails; migrations stay. Feature off without a deploy: remove `YTIMESY_LOCAL_DEVICES`.

## After

1. Build the app on the owner's Mac (`cd packages/desktop && pnpm dist:dir`, unsigned) and sign in: the owner's real chats, projects and Y² should appear; the computer pairs itself; remote starts are OFF for already paired computers until enabled in the app.
2. Smoke test (runbook section 5).
3. Report back to the desktop session: what ran, what was skipped, anything unexpected.
