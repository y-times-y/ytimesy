# Desktop app: production deploy handoff

For the session that holds the production project secrets (`PRODUCTION_ENV_FILE`, `CLOUDFLARE_DEPLOY_TOKEN`, and the live turn-box key pair forwarded by `deploy-production-from-secret.ts`). Written 2026-12-02 (Pacific). The owner chose this route: the desktop branch is prepared elsewhere and this session runs the production steps. Related: [desktop-go-live-runbook.md](desktop-go-live-runbook.md), [desktop-launch-checklist.md](desktop-launch-checklist.md).

## Rules that must hold

- **Never generate a new box key pair.** The pair was rotated on 2026-12-02 (the AWS origin holds the same one). A new pair breaks the running turn boxes. Deploy with `deploy-production-from-secret.ts` so the live pair is forwarded to both Workers.
- Deploy only from a clean detached checkout equal to `origin/main`; one deploy at a time; `YTIMESY_GO_LIVE=1` is set by that script. Every production deploy must run with `YTIMESY_WORKSPACE_HOST_TUNNELS=true` or the infra plan guard refuses (it would delete the workspace host routes). A deploy resets the per-user machine ceiling to its default (40); the production session raised it to 150 for an AWS-origin rehearsal and wants it reset. The production session asks to be told before the deploy starts (it also has an AWS-origin DNS switch rehearsal it will not start while this deploy is in flight).
- `YTIMESY_LOCAL_FIRST` is the per-user allowlist of the local-first store (same style as `YTIMESY_LOCAL_DEVICES`). Production sets it on the Workers to the owner's user id only (the id comes from the production `auth_user`; it is not in the repo). No desktop environment variable is needed: an installed app asks the edge (`/box/v1/device/local-first`, device identity) and follows the answer. Unset: nobody is on it and the app behaves as before.
- The first-word long poll is gone (phase 4 removed `POST /box/v1/device/wait`): computers hold one standing connection to a `DeviceHub` Durable Object (a new Durable Object class, wrangler migration v6, binding `DEVICE_HUBS` on the edge executor). The deploy therefore ships a Durable Object migration; check the infra plan shows it as an addition only. Desktop apps older than this release keep working over HTTP.

## Before the deploy (done in the desktop session, repeated here as a checklist)

1. The desktop branch (`desktop-try`) is pushed and merged to `main` through normal review, with `origin/main` merged in last. Gate on that commit: `YTIMESY_TARGET=cloudflare pnpm build`, `pnpm check:bundle`, `pnpm check:first-paint` (8 ok), targeted tests (known unrelated failures: `environment-settings.test.tsx`, `tool-mapping.test.ts` compacting, many `src/server/adapters` tests on a Mac, the Y² matrix test).
2. `ls supabase/migrations | cut -c1-14 | sort | uniq -d` prints nothing.

## Migrations (production: the OWNER runs them himself in his own terminal; the production session is not allowed to)

```sh
MIGRATION_DATABASE_URL=<production url> pnpm db:migrate                       # dry run: lists "not recorded"
MIGRATION_DATABASE_URL=<production url> pnpm db:migrate --apply --only <file> # one file at a time, in the order below
```

`db:migrate` runs each file in its own transaction. A file whose first line is `-- migrate:no-transaction` runs outside one, statement by statement (only `20261121200200_local_devices_queue_index.sql`, because `CREATE INDEX CONCURRENTLY` cannot run in a transaction). Every transactional file starts with `set local lock_timeout = '5s'` and a `statement_timeout`: if a table is busy the file fails and rolls back whole; nothing changed, just run it again.

Production's pending list (dry run, read-only), with what each file locks:

| # | When | File | Locks to expect |
|---|------|------|-----------------|
| 1 | Early, days before | `20261121200000_local_devices.sql` | Metadata only: new `local_device` table, new `agent_session`/`api_turn` columns (constant default, no scan), checks added NOT VALID. Brief ACCESS EXCLUSIVE on `agent_session` and `api_turn` (milliseconds, 5 s cap). |
| 2 | Early | `20261121200100_local_devices_validate.sql` | VALIDATE of the three checks: scans `agent_session` and `api_turn` under SHARE UPDATE EXCLUSIVE. Reads and writes continue; only other DDL and vacuum wait. |
| 3 | Early | `20261121200200_local_devices_queue_index.sql` | `CREATE INDEX CONCURRENTLY` on `api_turn`: no write block. Re-run is safe (it drops a leftover INVALID index first). Check `select indexrelid::regclass from pg_index where not indisvalid` is empty after. |
| 4 | Early | `20261130110000_local_device_capabilities.sql`, `20261201090000_chat_device_adopt_branch.sql`, then `20261201090100_chat_device_adopt_branch_validate.sql` | One `agent_session` column (metadata only), then a VALIDATE (SHARE UPDATE EXCLUSIVE). |
| 5 | Early | `20261202130000_local_device_remote_starts.sql`, `20261203020000_local_first_hub.sql` | `local_device` (new, tiny) and a new table. Existing paired computers get remote_starts off. |
| 6 | Before the Worker deploy (days ok) | `20261203030000_content_home.sql`, then `20261203030100_content_home_validate.sql` | MUST be applied before the new code: `api-turns.ts` selects `content_home` on every turn, so the old schema would fail every turn. Metadata-only columns, then the triggers (brief ACCESS EXCLUSIVE on six hot tables to attach them, 5 s cap), then a non-blocking VALIDATE. Inert while `YTIMESY_LOCAL_FIRST` is unset. Trigger cost: see below. |
| 7 | IMMEDIATELY before the deploy | `20261202120000_y_squared_per_computer.sql` | Drops the old one-Y²-per-project index and builds the two new unique indexes in one transaction on `agent_session` (a table of chats; a scan of its partial predicate, well under a second). Until the new code is live the old Worker's `ensureYSquaredChat` (`on conflict (user_id, project_id) where chat_role='y2' ...`) fails when a project has no Y² yet (projects with a Y² are unaffected). |

| 8 | Before the Worker deploy (written 2026-12-05, NOT applied anywhere) | `20261205000000_local_folder_project.sql` | MUST be applied before the new code: `projects.ts` selects `project.kind` and `local_folder_id` on every project read. Folder projects (the desktop 'Open a folder' step: a project with no GitHub repository): `repository_id` and `installation_id` lose NOT NULL, `kind` (default `repository`) and `local_folder_id` are added, a NOT VALID shape check and a partial unique index. Metadata only, a brief ACCESS EXCLUSIVE on `project` (a small table). Inert: every row stays `repository`, and nothing writes a folder row unless the desktop app calls `addFolderProjectFn` (desktop app and `YTIMESY_LOCAL_DEVICES` only). Not applied to the owner's dev DB either until he says so. |
| 9 | Before the Worker deploy (written 2026-12-06, NOT applied anywhere) | `20261206010000_training_consent_cloud_first_use.sql` | MUST be applied before the new code: the desktop privacy card and the cloud dialog record the account's answer with source `cloud-first-use`, which the old check constraints on `training_consent` and `training_consent_event` reject. It drops and re-adds the two source checks (small tables, brief ACCESS EXCLUSIVE, 5 s cap if added). Inert: no existing row changes and nothing writes the new value except the desktop app's first-use answer. Safe to re-run. Not applied to the owner's dev DB until he says so. |
Order rule: files 1 to 6 are additive and backward compatible with the live Worker; apply them in this order and check the dry run lists nothing else you did not expect. File 7 goes last, then deploy at once. Apply 6 before 7 (file names sort the other way). Re-running a main file re-adds its checks NOT VALID, so run its `_validate` file again after. All are safe to re-run after a failure (`if not exists` / `drop ... if exists`), except that a `no-transaction` file stops at the failing statement and stays unrecorded until it succeeds.

Content-home triggers (file 6): the triggers run for every user's writes, flag on or off, so they are built to cost almost nothing. `agent_session` and `api_turn` use a row trigger with `WHEN (new.content_home = 'device')`, so account chats never call the function. `agent_session_item`, `agent_task_command_receipt`, `agent_peer_inbox` and `api_turn_message` use statement triggers with a transition table: one indexed join to the chat row per statement instead of a plpgsql call plus lookup per row. Measured on the rehearsal Postgres (17), 100k tiny rows, median of 3: item insert 128 ms with no triggers, 710 ms with the first version, 138 ms now (+8%); item update 285 / 950 / 330 ms; turn and chat insert and update: no measurable difference now (the first version cost +35%). Real rows are larger, so the relative cost is smaller.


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
