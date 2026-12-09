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

From this branch, in order: `20261121200000_local_devices.sql`, `20261130110000_local_device_capabilities.sql`, `20261201090000_chat_device_adopt_branch.sql`, then any later desktop files that land (Y² per computer, remote starts). Main's own pending files (read `transcript_rows_source` and `api_turn_message_rows` first, they replace functions and triggers). Apply before the Workers that read them. All are additive EXCEPT `20261202120000_y_squared_per_computer.sql`, which drops the old one-Y²-per-project index: the live Worker's `ensureYSquaredChat` (`on conflict (user_id, project_id) where chat_role='y2'...`) fails until the new code is deployed, so apply that one immediately before the deploy (projects that already have a Y² are unaffected; only creating a first Y² fails in the gap). The `*_validate.sql` and `*_queue_index.sql` files that follow some of them are separate on purpose (no long write locks; the index file runs outside a transaction); exact order and locks are in [desktop-deploy-handoff.md](desktop-deploy-handoff.md). Finish with a dry run that says the database is up to date.

## 2. Production settings (names only; values never in chat or commits)

DO NOT generate a new key pair: it was rotated on 2026-12-02 for the turn boxes (the AWS origin holds the same pair), and a new pair would break the running boxes. Deploy from the environment that holds the project secrets (`deploy-production-from-secret.ts`, which forwards the live pair) so the same pair reaches both Workers. Generating a pair applies only to a first-ever setup. On both Workers: `TURN_BOX_EDGE_PRIVATE_KEY`, `TURN_BOX_EDGE_PUBLIC_KEY` (same pair on both; generate with `node --import tsx scripts/turn-box-keys.ts keypair --private-key-out <file>`), and `YTIMESY_LOCAL_DEVICES=<your production user id>` (the id in the production `auth_user`, not the development one). To put your own account on the local-first store, also set `YTIMESY_LOCAL_FIRST=<the same user id>` on the Workers (same list style; never in the repo). The installed desktop app follows the server: it asks, and no desktop variable is needed. A new local store is plain text (no key, no keychain use, no recovery key dialog; docs/design/local-first-chats.md, 2026-12-09); a store made before that stays encrypted and keeps its key. Remove the variable to turn it off for new chats; existing local chats stay readable. Details and the other variables: checklist section 3.

### Public launch: local by default (decided 2026-12-09)

A new desktop user's Super agent is the one on their computer; the cloud one appears only for a project they start in the cloud (a GitHub repository project is a server project). That is the local-only rollout for everyone. On both Workers set, in addition to the keys above:

- `YTIMESY_LOCAL_DEVICES=*`
- `YTIMESY_LOCAL_FIRST=*`
- `YTIMESY_LOCAL_ONLY=*` (it also needs local-first; the app asks the server for both)

Rules: values are set by you, never in the repo or in chat. The AWS origin publish deletes any setting its own environment does not carry, so put these three in the environment the publish reads before it runs (see the origin-publish note in your notes) and check them after. Off switch with no code deploy: clear `YTIMESY_LOCAL_ONLY` (everyone returns to cloud projects; existing local chats stay readable on their computers). Known limit: with local-only on, the web app reaches a user's local chats only while their computer is online; the cloud-connection hand-off (a user later using cloud models or cloud projects from the same account) is not built yet.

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
5. Y² (computer) answers; a cloud Y² appears only for a project started in the cloud. With local-only on, a brand-new account that adds a folder sees one local Super agent and no cloud one.
6. Remote starts are off by default (they gate NEW chats from other devices). With them off, a web follow-up into a chat that already lives on this computer is accepted, and a new chat from the web is refused. Enable them in Settings, start a new chat from the web, then disable.
7. Check a local commit's attribution: `git log -1 --format='%an <%ae> | %cn <%ce>%n%b'` in the worktree shows you (your connected GitHub identity, else your git config) as author, `ytimesy-agent[bot]` as committer and one `Co-authored-by: ytimesy-agent[bot]` line; your repository's `.git/config` and hooks are unchanged.
8. Move to cloud on a chat whose repo has a GitHub remote.

## Later (not needed for stage 0)

Signing and notarization, Windows and Linux checks, tag `desktop-v<version>`, channels and staged rollout: checklist sections 5 and 6.
