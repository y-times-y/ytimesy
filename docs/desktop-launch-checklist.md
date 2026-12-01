# Desktop app launch checklist

Ordered plan to take the desktop branch (`desktop-try`) to public. Every step is
a person's action; nothing here runs by itself. Written 2026-11-30 against
`desktop-try` commit 66589306. Where a value is not in the repository it says
**owner to set** and names the variable.

Related: [desktop-release.md](desktop-release.md) (build, sign, feeds),
[local-execution.md](local-execution.md) (design), [desktop-known-limitations.md](desktop-known-limitations.md),
[desktop-legal-proposal.md](desktop-legal-proposal.md).

## Blockers found while writing this (fix before step 1)

| # | Finding | Evidence | What to do |
|---|---|---|---|
| B1 | **Fixed in code (verify at the first deploy).** The production deploy now forwards `YTIMESY_LOCAL_DEVICES`, `YTIMESY_DEVICE_EDGE_URL`, `TURN_BOX_EDGE_PRIVATE_KEY` and `TURN_BOX_EDGE_PUBLIC_KEY` from `.secrets/production.env` to **both** Workers as secret bindings (`localChatSettings` in `scripts/production-settings.ts`; the web Worker needs both keys because it signs device identities when pairing). Only names that are set are forwarded: with `YTIMESY_LOCAL_DEVICES` unset the feature stays off. When it is set, the preflight (`scripts/production-preflight.ts`) refuses the deploy unless both keys are present and are a valid Ed25519 pair, and checks `YTIMESY_DEVICE_EDGE_URL` is a production origin. | `tests/production-settings.test.ts`, `tests/production-preflight.test.ts`; `node --import tsx scripts/deploy-production.ts --preflight-only`. | Put the four names in `.secrets/production.env` (make a pair with `scripts/turn-box-keys.ts`; keep the private key in the password manager). Do **not** `wrangler secret put` them: the Alchemy deploy declares the Worker's full binding set, and whether a hand-set secret survives it is **not verified** (the docs only say secrets set outside Alchemy are never deleted; `TOKEN_VAULT_KEY` relies on that). A value in `production.env` is uploaded on every deploy and overwrites a hand-set one of the same name. To turn the feature off, remove `YTIMESY_LOCAL_DEVICES` from the env file **and** run `wrangler secret delete YTIMESY_LOCAL_DEVICES` on both Workers (Alchemy deletes only what it uploaded and no longer declares, so check the secret list after the deploy). |
| B2 | **Two migrations share the version `20261130030000`.** This branch has `20261130030000_local_device_capabilities.sql`; main has `20261130030000_background_job.sql`. `scripts/db-migrate.ts` records only the first 14 digits as the primary key of `supabase_migrations.schema_migrations` and skips any file whose 14 digits are recorded. | `scripts/db-migrate.ts` (`recorded.has(file.slice(0, 14))`). | Rename the branch's file to an unused version (later than main's newest) before merging, and update the file name in step 2 and in `docs/local-execution.md`. If `background_job` is already applied in production, the branch's file would otherwise be silently skipped and the Worker would then fail on the missing `capabilities` column. |
| B3 | **The workflow at `.github/workflows/desktop.yml` only builds artifacts** (tag or manual run). The draft-release and promote workflow is still the parked copy at `packages/desktop/ci/desktop.yml`; the two files differ. | `diff .github/workflows/desktop.yml packages/desktop/ci/desktop.yml`; `.github/workflows/desktop.yml` has one job, `build`. | Replace the live file with the parked one (step 5). Pushing a workflow file needs your own credentials; the server's GitHub token cannot. |
| B4 | The branch is behind `origin/main` (merge base 613fee5b); five main migrations are not in it. | `git diff --name-status origin/main HEAD -- supabase/migrations`. | The engineer merging main handles it; this checklist applies after that merge. |

## 1. Pre-merge gate

Run from a clean worktree of the branch after merging `origin/main`. All must pass.

```sh
pnpm install --frozen-lockfile && (cd packages/desktop && pnpm install --frozen-lockfile)
pnpm test                 # vitest run (whole repo)
pnpm typecheck            # routes, edge bundle, workflows types, tsc
pnpm lint                 # biome check .
pnpm build                # vite build
pnpm check:bundle         # scripts/check-bundle-size.ts
pnpm check:first-paint    # scripts/first-paint/run.ts (no snap or hydration mismatch)
pnpm previews             # only if sidebar/chat/composer changed; commit the regenerated files
cd packages/desktop && pnpm typecheck
xvfb-run -a env HARNESS_DRIVE=1 node --import tsx packages/desktop/harness/local-serve.mts
xvfb-run -a node --import tsx packages/desktop/harness/sign-in-serve.mts
```

(The two harnesses need Linux with `xvfb`; they also run in the desktop
workflow.) Then confirm:

- [ ] `git merge-base --is-ancestor origin/main HEAD` succeeds (main is in the branch).
- [ ] `ls supabase/migrations | cut -c1-14 | sort | uniq -d` prints nothing (no duplicate versions; see B2).
- [ ] `node --import tsx scripts/deploy-production.ts --preflight-only` (needs `.secrets/production.env`) passes. It builds the web and checks the settings of both Workers; it deploys nothing.
- [ ] Merge to `main` through your normal review. Production deploys come only from a checkout equal to `origin/main`.

## 2. Migrations (owner runs them; the agent does not)

Production migrations are run by the owner. Apply them **before** the web Worker
and the edge executor that read them. Old Workers keep working after them (the
changes only add columns, tables and a wider check), so applying early is safe
and a code rollback needs no migration rollback.

New in this branch (`git diff --name-status origin/main HEAD -- supabase/migrations` shows `A`):

| File | What it does | Additive? |
|---|---|---|
| `20261121200000_local_devices.sql` | Creates `public.local_device` (paired computers; RLS on, no grants to `anon`/`authenticated`). Adds `agent_session.execution_place` (`cloud` default, or `device`), `device_id`, `device_folder` and a check that a device chat has a folder. Adds `api_turn.device_id`, widens `api_turn_executor_check` to allow `device`, and a partial index for the device queue. | Yes. Existing rows get `execution_place = 'cloud'`. The check constraints are dropped and re-added, which scans `agent_session` and `api_turn` briefly. `lock_timeout` is 5 s, so a busy table makes it fail cleanly: run it again. |
| `20261130030000_local_device_capabilities.sql` (rename first, B2) | Adds nullable `local_device.capabilities jsonb` (an object, at most 64 KiB). | Yes. |

Not from this branch: the other five files that `git diff origin/main --name-only
-- supabase/migrations` lists (`background_job`, `claude_call`,
`crew_and_user_hub_tables`, `transcript_rows_source`, `api_turn_message_rows`)
are on main and absent from this branch; merging main brings them in. Their
state in production is unknown to this document: the dry run below shows it.
`transcript_rows_source` and `api_turn_message_rows` create and replace
functions and triggers, so read them before applying; they are not the
desktop's.

Steps (target the production database with `MIGRATION_DATABASE_URL`; never
`supabase link` production):

```sh
MIGRATION_DATABASE_URL=<production url> pnpm db:migrate            # dry run: lists files "not recorded"
MIGRATION_DATABASE_URL=<production url> pnpm db:migrate --apply --only <file>   # one file at a time
```

The deploy script runs the same check and refuses while any file is not
recorded, so a forgotten migration stops the deploy rather than the app.

## 3. Production settings

Set on **both** production Workers unless noted. Names only here; values never go in
chat, files or commits.

| Variable | Worker | Value | Notes |
|---|---|---|---|
| `TURN_BOX_EDGE_PRIVATE_KEY` | edge **and** web | owner to set | Ed25519. Generate: `node --import tsx scripts/turn-box-keys.ts keypair --private-key-out <file>` (writes the private key to an owner-only file, prints the public key). The web Worker signs device identities when a computer pairs; the edge checks them on every claim. Both Workers must hold the same pair. Keep the private key in the password manager. |
| `TURN_BOX_EDGE_PUBLIC_KEY` | edge **and** web | printed by the command above | Min 40 characters (`turn-box-routes.ts`). |
| `YTIMESY_LOCAL_DEVICES` | edge **and** web | comma-separated user ids, or `*` | Unset or empty means the feature is off (the edge answers 404 for the device routes while this and `YTIMESY_BOX_TURN_USERS` are both empty; Settings says local chats are not available). Start with the owner's **production** user id (from `auth_user` in the production database; the development id is different), then add testers, then `*`. See staged rollout. |
| `YTIMESY_DEVICE_EDGE_URL` | web | optional | Where the app reaches the edge. Defaults to `https://edge.ytimesy.com` when `APP_URL` is `ytimesy.com`; otherwise pairing fails with "Local chats are not set up on this server yet." Leave unset for production. |
| `YTIMESY_USER_5H_MICRO_USD` | both | deploy default `6000000` ($6) | Per-user rolling 5-hour allowance, micro-USD (1,000,000 = $1). Read by the code; the deploy script sets the default from `scripts/usage-allowance-defaults.ts` unless the environment overrides it. Owner to set only to change it. |
| `YTIMESY_USER_WEEKLY_MICRO_USD` | both | deploy default `30000000` ($30) | Per-user weekly allowance. |
| `YTIMESY_FLEET_MONTHLY_MICRO_USD`, `YTIMESY_FLEET_LIFETIME_MICRO_USD` | both | owner to set | Required by the deploy script and preflight. |

There is **no** per-user monthly variable: the code reads only the 5-hour and
weekly ones (an older `.env.example` named a monthly one that nothing read; the
current `.env.example` lists the 5-hour and weekly names).

How these reach the Workers is blocker B1.

**Sign-in providers.** Desktop sign-in adds no provider callback. The browser
signs in through the website's own flow (Better Auth's existing callbacks); the
loopback redirect to `http://127.0.0.1:<port>/ytimesy-sign-in` is between our
server and the app, not registered with GitHub or Google. Check that the
existing OAuth apps are unchanged and working on `https://ytimesy.com`:
GitHub OAuth app (`GITHUB_OAUTH_CLIENT_ID`/`_SECRET`) and Google
(`GOOGLE_CLIENT_ID`/`_SECRET`), each with its production callback (Better Auth's
default is `https://ytimesy.com/api/auth/callback/github` and `.../google`; confirm in each
provider's console, not verified here). The new routes on the web Worker are
`/api/desktop/sign-in`, `/api/auth/desktop/finish` and `/api/auth/desktop/exchange`.

## 4. Deploy order, rollback

Rules from the repository (`AGENTS.md`, `scripts/deploy-production.ts`):

- Deploy only from a checkout equal to `origin/main` with no changed tracked files; the script and the web build both refuse otherwise (`YTIMESY_ALLOW_UNVERIFIED_SOURCE=1` and `--allow-unverified-source` are for a hotfix you approved).
- One production deploy at a time (a lock; a concurrent deploy fails the other's build-id smoke check and both roll back).
- Command (and only this): `node --import tsx scripts/deploy-production-from-secret.ts --confirm-production`. It sets `YTIMESY_GO_LIVE=1` because production already serves the app host; without it the web Worker would lose its route.
- Never hand-roll `vite build` plus `wrangler deploy`; infrastructure changes go through `scripts/infra.ts plan|deploy` (run `plan` first).

Order:

1. Migrations (step 2), verified with a dry run showing "Database is up to date."
2. Settings of step 3 in place (B1).
3. One deploy: the script builds with one build id, uploads the edge executor and the web Worker as one version each, smoke-checks both against that build id, checks the live Worker bindings, then publishes the turn box program. Open tabs reload onto the new build; for one deploy an old client talks to the new server.
4. Only then the desktop release (step 5): the installers depend on the server routes of step 3.

Rollback:

- **Web and edge:** the script rolls both Workers back to the versions they served before if the smoke check fails. By hand: `pnpm exec wrangler deployments status --json --config <config>` then the rollback step the script prints. Migrations stay applied (they are additive).
- **Feature off without a deploy:** remove `YTIMESY_LOCAL_DEVICES` (or set it to a user id only the owner has) on both Workers. Settings then says local chats are not available and the edge stops accepting device claims. What a chat already placed on a computer shows afterwards is not verified.
- **Desktop:** promote the previous good version to the channel (step 5).

## 5. The desktop release

Version comes from the tag: `desktop-v<version>` sets `packages/desktop`'s version
at build time (`0.1.0` in `package.json` is a placeholder). A tag with a hyphen
(`desktop-v0.3.0-beta.1`) is a prerelease. No `desktop-v*` tag exists yet.

1. **Install the full workflow** (B3): `cp packages/desktop/ci/desktop.yml .github/workflows/desktop.yml`, commit, push from your own checkout.
2. **Decide signed or unsigned** (details in [desktop-release.md](desktop-release.md)):
   - Unsigned: macOS needs right-click > Open the first time and **cannot auto-update**; Windows shows SmartScreen. Fine for owner and beta testers; not for stable.
   - Signed: add the GitHub repository secrets `DESKTOP_MAC_CSC_LINK`, `DESKTOP_MAC_CSC_KEY_PASSWORD`, `DESKTOP_APPLE_ID`, `DESKTOP_APPLE_APP_SPECIFIC_PASSWORD`, `DESKTOP_APPLE_TEAM_ID`, `DESKTOP_WIN_CSC_LINK`, `DESKTOP_WIN_CSC_KEY_PASSWORD` (all **owner to set**). Windows keys from a hardware or cloud HSM cannot be exported as `.pfx`; that case (Azure Trusted Signing) is not wired. Notarization is passed through `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`; a comment in `packages/desktop/electron-builder.yml` names a different set (`APPLE_API_KEY*`). Whether electron-builder notarizes with the first set is **not verified**: do a signed dry run (`build` action) and check the log before relying on it.
3. **Tag:** `git tag desktop-v<version> <origin/main commit> && git push origin desktop-v<version>`. CI runs the desktop tests, typecheck, build and the Linux end-to-end harnesses, builds three systems and makes a **draft** release with installers and `latest*.yml`.
4. **Check the draft** with the smoke test (step 7) on a Mac and a Windows PC. Publish the draft (GitHub > Releases).
5. **Promote:** Actions > Desktop > Run workflow > `promote`, version, channel. It copies that version's `latest*.yml` to the release `desktop-beta` or `desktop-stable` (created on first use). Installed apps check every 4 hours and at start, download in the background and install when the app quits.
6. **Gradual rollout:** add `stagingPercentage: 10` to the promoted `latest*.yml` files (then 50, then remove it).
7. **Rollback:** promote the previous good version to the channel; the feed is authoritative (`allowDowngrade`), so apps install it at their next quit. A version that starts three times without staying up a minute checks the feed at once and offers the last good version's download page (`src/update-health.ts`).

The installers' download links are on public GitHub releases of
`y-times-y/ytimesy`; the update feeds fetch from the same place, so the
repository's releases must be publicly readable.

## 6. Staged rollout

| Stage | Who | How | Move on when |
|---|---|---|---|
| 0 | Owner only | `YTIMESY_LOCAL_DEVICES=<owner production user id>`; unsigned or signed build installed by hand; no channel promoted. | The smoke test passes on a real Mac and Windows PC, and one local chat runs end to end, including Move to cloud. |
| 1 | Beta | Add tester user ids to `YTIMESY_LOCAL_DEVICES`; promote a `-beta.N` build to `desktop-beta`; testers pick Beta in Help > Updates. | A week with no new client errors or claim failures, and usage within the allowances. |
| 2 | Stable | `YTIMESY_LOCAL_DEVICES=*`; promote to `desktop-stable` with `stagingPercentage` 10, 50, then none. | Same signals at each step. |

Watch (all through the website's PostHog project, plus the Workers' logs):

- **Client errors:** `desktop_event` with names `offline_shown`, `page_crashed`, `update_ready` and the local runner states; `$exception` is dropped while a local chat is open. Events are sent only under the person's analytics choice, so absence of events is not absence of problems.
- **Device claim failures:** the edge Worker's logs for `/box/v1/device/claim` and the other `/box/v1` device routes; server logs name ids and status only. Pairing errors surface in Settings as "Local chats are not set up on this server yet." (keys or URL missing) or "Local chats are not enabled for your account yet." (user id not in `YTIMESY_LOCAL_DEVICES`).
- **Turns:** `turn_started` / `turn_finished` with `place: "device"`: counts, outcome, duration.
- **Usage:** the per-user 5-hour and weekly windows. A local step makes no model request to ytimesy, only a checkpoint and progress messages; whether local turns count toward the allowance is not verified here.
- **Updates:** the share of `desktop_version` values in `$pageview` events, to see a promotion land.

Kill switches, fastest first:

1. `YTIMESY_LOCAL_DEVICES` removed (or narrowed) on both Workers: hides and stops the feature server-side, no new installer.
2. Roll the channel back to the last good version (step 5, item 7).
3. Un-promote by promoting an older version to `desktop-stable` and `desktop-beta`; deleting a published release is not needed.
4. Web deploy rollback (step 4).

## 7. Ten-minute smoke test (per OS)

Do this on a real Mac and a real Windows PC with the draft release's installer;
Linux when you have a machine. It is the list in [desktop-release.md](desktop-release.md#ten-minute-manual-check-macos-and-windows), compressed.
Write down anything that differs.

1. **Install and open** (1 min). macOS: open the `.dmg`, drag to Applications, open (unsigned: right-click > Open). Windows: run the setup `.exe` (unsigned: More info > Run anyway). Linux: make the AppImage executable and open it. The window shows ytimesy.com and the tray or menu bar icon appears.
2. **First run** (1 min). One "Your privacy choice" step with "Help improve ytimesy" and "Share anonymous usage stats"; no cookie banner (`src/features/analytics/usage-choice.tsx`).
3. **Sign in with GitHub, then Google** (2 min). "Continue in your browser", approve, the browser says you are signed in, the app shows your projects. Then email and password sign-up with the 6-digit code.
4. **This computer** (2 min). Settings > This computer: under "Run chats here" name the computer and press Turn on; "What this computer needs" shows Git (and Git Bash on Windows) and Claude Code as found or not found, add a project folder, add a model key or sign in with ChatGPT. New chat: "Where it runs" shows this computer and its project folder (no repository or branch picker). Send a message: it runs, the change is committed on a `ytimesy/local-...` branch in a worktree beside the folder, and the sidebar shows the laptop icon on the chat.
5. **Move to cloud** (1 min). On that chat choose Move to cloud: the branch is pushed to `origin` and the next message runs in the cloud.
6. **Notifications, tray, quit** (1 min). Switch away during a chat; a notification arrives and clicking it opens the chat. Windows/Linux: closing the window with a paired computer keeps it in the tray; Quit with a running local chat asks first.
7. **Launch at login, offline** (1 min). Tray > Launch at Login, sign out and in again to the computer: starts without a window. Wi-Fi off, View > Reload: "Can't reach ytimesy" retries and recovers.
8. **Update** (1 min, once per release). From the previous build on the beta channel, promote the new one and confirm "Restart to Update" appears and the new version starts. Unsigned macOS will not update.
9. **Diagnostics** (30 s). Help > Copy Diagnostics, paste: versions and states only.

Also once, from another device: sign in at ytimesy.com in a browser, start a new chat with "Where it runs" set to the online computer, and see the run appear in the app's computer.

## 8. Support

- **Help > Copy Diagnostics** (also on the crash dialog) copies, as JSON: app version, packaged or not, Electron/Chrome/Node versions, uptime minutes, update channel and state, platform, OS release, architecture, locale, whether the keychain works, local-chat state (paired, runner state, running count, number of folders, provider ids, whether Git, Git Bash and Claude Code were found), the last 20 app event names and the last 5 renderer exits (reason and exit code). Never a path, folder or file name, URL, key, account or chat text (`packages/desktop/src/diagnostics.ts`). **Help > Report an Issue** opens GitHub issues for `y-times-y/ytimesy`.
- **Where state lives** (Electron's per-user data folder, `app.getPath("userData")`: `~/Library/Application Support/ytimesy` on macOS, `%APPDATA%\ytimesy` on Windows, `~/.config/ytimesy` on Linux; the exact folder name is from Electron's defaults and not verified on a packaged build): `local-chats.json` (device identity, model keys encrypted with the OS keychain, folders), `window-state.json`, `update-health.json`.
- **Logs:** the app writes **no log file** of its own (no logger in `packages/desktop/src`). For a bug report, diagnostics are the primary evidence. A local chat's work is in its worktree and `ytimesy/local-...` branch (worktrees in `<repo>/../.ytimesy-worktrees/`), and helper-fork bookkeeping in `~/.ytimesy/helper-forks/` (`YTIMESY_STATE_DIR`).
- **Reset a stuck pairing:** Settings > This computer > Turn off (unpairs), or remove the computer under "Your computers" from any browser.
- Support mailbox: `support@ytimesy.com`.
