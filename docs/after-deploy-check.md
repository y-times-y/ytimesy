# After-deploy check and automatic rollback

Right after a production deploy goes live (`.github/workflows/production-deploy.yml`,
and `origin-deploy.yml` for origin-only releases), the synthetic test account
(docs/testing-live.md) drives https://ytimesy.com in headless Chrome on the
GitHub runner. If a path fails twice, the deploy is rolled back at once, with no
waiting period and no person, and the rollback is verified.

Code: `scripts/after-deploy-check.ts` (the command), `after-deploy-plan.ts`
(every decision, no I/O), `after-deploy-journeys.ts` (the paths),
`after-deploy-rollback.ts` (Cloudflare and AWS), `after-deploy-report.ts` (the
issue). Tests: `tests/after-deploy-plan.test.ts`, `tests/after-deploy-rollback.test.ts`.

## What runs after a deploy

1. **Before the deploy, the rollback point** (`capture`): each Worker's serving
   versions and traffic split (Cloudflare API), the origin's release pointer
   (`/ytimesy/origin/release` in SSM), and the build each host reports
   (`/api/version`, `edge.ytimesy.com/health`, `origin.ytimesy.com/healthz`).
   If it cannot be read after three tries, the deploy stops before anything ships.
2. **After the new build answers, the paths** (`check`), in order:

   | Path | Turns |
   | --- | --- |
   | Sign in as the test account (mint a 15-minute session) | 0 |
   | The thread list loads | 0 |
   | Open a cloud chat (sidebar New chat) | 0 |
   | Send one message on a cheap model (GPT-6.1 Terra, or the first of the `FIRST_MODELS` list the account offers), get the reply | 1 |
   | Switch the chat's model (GPT-6.1 Sol), send again: the reply arrives, no model-switch notice, the sidebar lists the new model, the composer shows it | 1 |
   | Stop a running turn (`sleep 90` asked, Stop pressed): the turn ends with "Stopped", not an error | 1 |
   | The Super agent opens and answers | 1 |
   | Reload: the chat shows the same messages and the same model as before the reload | 0 |

   A path whose prerequisite failed is not tried. Screenshots and page text of
   every failed path are uploaded as the run's `after-deploy-check` artifact.
3. **A failure is confirmed** by running every path once more. Only a second
   failure rolls back. A failure of the check's own machinery (Chrome did not
   start, the test session's hourly limit, a refused token), or
   the test account's own plan being used up, never rolls back: the
   deploy stays, the run shows a warning and an issue is opened.
4. **Rollback** (below), then **verification**, then a short note in the run
   summary and an issue labelled `deploy-check`.

Time: about 55 to 75 s for a passing run (measured 2026-12-12 against
production, four runs). A failure adds a second run (about a minute) and the
rollback with its verification (one to five minutes: the origin servers apply a
pointer on a one-minute timer). The step's limit is 20 minutes.

Model turns: 4 per run (3 one-word replies and one stopped turn), 8 when a
failure is confirmed. All on the test account's ChatGPT subscription
connection; never Bedrock, an API key or Anthropic credits. Everything else runs
on the GitHub runner.

## Rollback

`rollbackPlan` decides per piece, and each piece goes back only while it still
serves what this deploy left (read when the check starts); a newer deploy since
then is never undone:

- **Origin:** the release pointer goes back to the recorded release (not
  `release-previous`, which can name an older one), then `env-rev`. The
  servers take it one at a time (`rollServers`), as in a deploy, so the site
  keeps answering; if one does not take it, the others stay in service and the
  rollback is reported as failed. Until 2026-12-26 both restarted at once, and
  people saw a 502 meanwhile. Verified when every
  server that ran the failed release logs the recorded one healthy again.
- **Edge and web Workers:** a forced deployment of the recorded versions and
  split (`POST .../deployments?force=true`). This is the fix for the known
  gotcha: Cloudflare refuses an unforced rollback with error 10220 when a secret
  changed between the versions, every full deploy uploads its secrets with the
  code, and `wrangler versions deploy` never forces. Each version runs with the
  secrets it was uploaded with. `deploy-production.ts`'s own smoke-check
  rollback uses the same forced call now. A Durable Object class change between
  the versions still blocks a rollback (Cloudflare refuses it); the summary says
  so and the step fails.
- An origin-only release leaves the Workers alone, so they are already on their
  recorded versions and are left.
- **Verified** when the site, the origin and the edge report the recorded builds
  three reads in a row (the page, the origin and the real-time hub must agree, or
  open tabs reload in a loop).

Not rolled back: **database migrations** (the summary lists the migration files
added since the previous `deploy-*` tag, and the previous build then runs on the
migrated database), and the **origin settings** a full deploy wrote to SSM.

If the deploy never served its new build ("Wait for the new build" failed), the
production workflow runs `rollback` to the recorded point too.

By hand, with the same secrets in the environment:

```sh
node --import tsx scripts/after-deploy-check.ts rollback --target production --point rollback-point.json
```

## Secrets

In the `production` environment (names only):

| Secret | Status | Without it |
| --- | --- | --- |
| `PRODUCTION_ENV_FILE` | exists; the test account's token is worked out from it in a step of its own (`scripts/test-session-token-from-secret.ts`) | the check is skipped with a warning; the deploy is not failed |
| `CLOUDFLARE_DEPLOY_TOKEN` | exists | the Workers are not in the rollback point; they cannot be rolled back |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | exist | the origin cannot be rolled back |

The workflows need `issues: write` (set) to open the `deploy-check` issue. The
AWS deploy user already has what the rollback uses (`ssm:GetParameter`,
`ssm:PutParameter` on `/ytimesy/origin*`, `logs:FilterLogEvents`).

## Watch only, on the live site

"Live check (watch only)" (`.github/workflows/live-check.yml`, run by hand from
the Actions tab) drives the same paths against production and rolls back
nothing: it has no Cloudflare or AWS access. It works the test account's token
out from `PRODUCTION_ENV_FILE` (`scripts/test-session-token-from-secret.ts`), so
no separate secret is needed.

With `check: machine-size` it grows one real machine instead (`scripts/machine-size-live.ts`):
a new thread's machine says how much memory it has, Large is picked beside the
model, and the same machine says it again. Two short turns.

## Dry run and development

```sh
# Drive the paths, roll back nothing (exit 1 when it would have rolled back):
node --import tsx scripts/after-deploy-check.ts check --target production --observe-only

# The development target: the web app at --base (the local dev server by default),
# the development edge Worker for rollback:
node --import tsx scripts/after-deploy-check.ts check --target development --base http://127.0.0.1:3000 --skip-model-paths

# The rollback proof on the development account (a throwaway canary Worker; about 30 s):
node --import tsx scripts/after-deploy-dev-proof.ts
```

The development web Worker has no public URL and the development test account
has no ChatGPT connection, so the rollback proof uses a canary Worker on the
development account: a good build, the rollback point, a broken build with a
changed secret, then the check. Proved 2026-12-12: the unforced rollback was
refused with 10220 ("A secret has changed since this version was active"), the
check failed twice, rolled the Worker back with the forced call, and verified
the good build served again; the canary was deleted. The good-build pass was
proved against production with `--observe-only` (all eight paths, 53 to 65 s,
4 turns).

## Seen on the first runs

The reload path reads a chat's messages the way a person finds them: a long
transcript renders only the rows near the view, so it scrolls the transcript to
the top until three scrolls in a row add nothing (`collectByScrolling`, the
approach of `TRANSCRIPT_USER_MESSAGES` in `packages/desktop/e2e/web.ts`). It
compares what it found before and after the reload.

On production (build `16d0c7ebffea`, 2026-12-13), even after scrolling, the
check's chat showed only its latest turn: one message found, and the earlier
replies were missing. The journeys of pull request #361 (a local stack with a
scripted model) find every turn, so the difference may come from the live path
(real ChatGPT subscription turns, a stopped last turn). It does not fail a path. The run prints it under "Seen, not failing a
path" and keeps `earlier-turns.png`, `.txt` and `.json` (the URL, the page's
text length and what was collected) in the `after-deploy-check` artifact.

## Follow-up: a Mac chat seen from the web

Not built: too heavy for every deploy now. A local chat's model runs on the
computer's own login (docs/local-execution.md), so a macOS runner would need
the test account's ChatGPT login on it, and the desktop app paired to the test
account. Plan:

1. A `desktop-pairing` capability action on `/api/internal/test-session`
   (`mint-device`): pairs a computer to the test account only, as auto-pairing
   does, and returns its device credential (15 minutes).
2. A job on `macos-latest` after the check: download the latest promoted
   desktop build, start it hidden with the e2e harness's development hooks
   (they work on a build from sources, not the packaged app, so build it from
   the deployed commit: about 8 minutes), point it at the minted device.
3. The model: a Codex `auth.json` for the test account's ChatGPT plan as a
   secret (`YTIMESY_TEST_CODEX_AUTH`), written to `~/.codex` on the runner.
   Risk: ChatGPT refresh tokens rotate on use, so a runner refreshing it can
   sign out the copy anywhere else; the job must write back the refreshed file
   (an encrypted artifact or an environment secret update through the API).
4. Paths from the web check's browser: the computer appears, a new chat on
   "This computer" sends one message and gets a reply, switches model, sends
   again. Two more turns per deploy, plus about 10 minutes of runner time, so it
   should gate deploys only after it has been stable for a week.
