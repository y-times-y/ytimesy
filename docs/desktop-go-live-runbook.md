# Desktop app: owner-only go-live (see your real chats)

Goal: sign in to the desktop app against ytimesy.com and see the same chats as the web app (stage 0 of [desktop-launch-checklist.md](desktop-launch-checklist.md)). Every step is yours to run; nothing here runs by itself. Written 2026-12-02 (Pacific).

Why it is needed: the dev runner talks to the development database, and ytimesy.com has no desktop sign-in routes until this branch is deployed (`/api/desktop/sign-in` is a 404 there).

## 0. Before anything

- All agent work merged into `desktop-try`; `git merge origin/main` done and conflicts resolved; `git merge-base --is-ancestor origin/main HEAD` succeeds.
- Full gate from a clean worktree: `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm build`, `pnpm check:bundle`, `pnpm check:first-paint`, `pnpm previews` (commit the regenerated files). Failures that also fail on a clean `origin/main` are not this branch's (known: `environment-settings.test.tsx`, `tool-mapping.test.ts` compacting, many `src/server/adapters` tests on this Mac).
- `ls supabase/migrations | cut -c1-14 | sort | uniq -d` prints nothing.
- Open the pull request, review, merge to `main`. Deploys come only from a checkout equal to `origin/main`.

## 1. Production migrations (you run them; one file at a time)

```sh
MIGRATION_DATABASE_URL=<production url> pnpm db:migrate                       # dry run: lists "not recorded"
MIGRATION_DATABASE_URL=<production url> pnpm db:migrate --apply --only <file> # each file
```

From this branch, in order: `20261121200000_local_devices.sql`, `20261130110000_local_device_capabilities.sql`, `20261201090000_chat_device_adopt_branch.sql`, then any later desktop files that land (Y² per computer, remote starts). Main's own pending files (read `transcript_rows_source` and `api_turn_message_rows` first, they replace functions and triggers). All additive; apply before the Workers that read them. Finish with a dry run that says the database is up to date.

## 2. Production settings (names only; values never in chat or commits)

On both Workers: `TURN_BOX_EDGE_PRIVATE_KEY`, `TURN_BOX_EDGE_PUBLIC_KEY` (same pair on both; generate with `node --import tsx scripts/turn-box-keys.ts keypair --private-key-out <file>`), and `YTIMESY_LOCAL_DEVICES=<your production user id>` (the id in the production `auth_user`, not the development one). Details and the other variables: checklist section 3.

## 3. Deploy

```sh
node --import tsx scripts/deploy-production.ts --preflight-only          # builds, checks both Workers, deploys nothing
node --import tsx scripts/deploy-production-from-secret.ts --confirm-production
```

Only from a clean checkout equal to `origin/main`; one deploy at a time. Rollback: the script rolls both Workers back if its smoke check fails; migrations stay (additive). Feature off without a deploy: remove `YTIMESY_LOCAL_DEVICES`.

## 4. The app on your Mac

Unsigned local build, no release needed:

```sh
cd packages/desktop && pnpm install --frozen-lockfile && pnpm dist:dir   # unpacked app in release/
```

Open it (first run: right-click, Open). Sign in with GitHub or Google in the browser it opens. Expected: your web chats, projects and Y² appear; local chats show with the laptop icon; the computer is paired automatically.

## 5. Smoke test (first run)

1. Sign-in returns to the app; your project list matches the web app.
2. A cloud chat opens and its right panel matches the web app.
3. New chat on This computer: a file is written in a separate worktree, committed on `ytimesy/local-...`, the reply shows.
4. In a non-git folder: the agent sets up git and says so in one line.
5. Y² (computer) answers; a cloud Y² appears only once the project has a cloud thread.
6. Remote starts are off by default; enable them in Settings, start a chat from the web, then disable.
7. Move to cloud on a chat whose repo has a GitHub remote.

## Later (not needed for stage 0)

Signing and notarization, Windows and Linux checks, tag `desktop-v<version>`, channels and staged rollout: checklist sections 5 and 6.
