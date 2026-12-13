# Nightly QA

A scheduled run that tests the app every night with no laptop: the whole
journey suite, then an agent that explores like a power user and turns what
it finds into failing journeys. Decision: the owner, 2026-12-12.

Workflow: `.github/workflows/nightly-qa.yml`. Runs at 02:00 Pacific
(standard time; 03:00 in summer), and by hand from Actions > Nightly QA > Run
workflow (with an optional shorter agent cap). One job on a macOS runner (free
for this public repository).

## What it does

1. Builds the latest `main` (web build for the stack, desktop app).
2. Runs the whole journey suite: `pnpm e2e:desktop`, every file in
   `packages/desktop/e2e/journeys` (the messy-data and control-matrix journeys
   included once they are on main). The journeys use the scripted model: no
   model spend. A red suite does not stop the night.
3. Runs a Claude Code session in the same job (`anthropics/claude-code-action`,
   pinned to a release commit) on the owner's Claude plan. Its job is below.
4. Posts one morning comment on the open issue labelled `nightly-qa` (made on
   the first run), dated in Pacific time: the suite's counts, the agent's own
   summary or why it did not run, and the draft PRs it opened
   (`scripts/nightly-qa-summary.ts`).

Artifacts kept 7 days: the suite's log and any failed journey's picture and
page text.

## The cap

At most 55 minutes of agent time a night.

- The agent is given its deadline (Unix time) and told to stop starting work
  10 minutes before it and to have its summary written by it.
- The step is stopped at 60 minutes regardless (`timeout-minutes`), and at
  400 turns. The morning comment is posted either way; a stopped agent shows
  as "stopped without a summary".
- A manual run can ask for less (`agent_minutes`), never more.

## Setup (owner, once)

On a computer signed in to Claude Code with the owner's plan:

```
claude setup-token
```

It opens the browser sign-in and prints a one-year token. Add it as a
repository secret (Settings > Secrets and variables > Actions > New repository
secret):

- Name: `CLAUDE_CODE_OAUTH_TOKEN`
- Value: the printed token

Nothing else. The run never uses an Anthropic API key. Renew the token when it
expires (a year), or when the morning comment says the login was refused.

Without the secret the agent part is skipped with a warning on the run and in
the morning comment, and the suite still runs.

## When the Claude plan is not available

No secret, a refused login, or a usage limit: the agent does not run, the run
shows a warning naming the reason, and the morning comment says it. The
reason is read from the agent's last result line only (never the whole log:
the repository is public).

### Codex fallback (asked for, not run)

The owner asked for the same exploration on the Codex CLI signed in with the
ChatGPT plan when the Claude plan is unavailable, but only through a
supported, official way. There is none for this repository, so the fallback
is skipped with a warning:

- OpenAI's own page for ChatGPT-plan sign-in in CI ("Maintain Codex account
  auth in CI/CD (advanced)", learn.chatgpt.com/docs/auth/ci-cd-auth) says "The
  right way to authenticate automation is with an API key" and "Do not use
  this workflow for public or open-source repositories." This repository is
  public.
- That flow keeps `~/.codex/auth.json` as a secret and writes the refreshed
  file back after every run. A GitHub-hosted job cannot write a repository
  secret back without a personal access token, and the file goes stale.
- The official `openai/codex-action` signs in with an API key or OIDC only; an
  API key is ruled out here.

What would make it possible: a self-hosted runner the owner controls (the
page's recommended case), kept private. Not set up.

## The agent's job

The prompt in the workflow points the agent here. It runs on the checkout of
`main`, after the suite.

1. **Time.** Check `date +%s` against the deadline before each new step. Stop
   starting new work 10 minutes before it. Write the summary before it.
2. **Do not repeat the suite.** Its log is in the folder the prompt names.
   Read which journeys failed; a failure there is already visible and needs no
   PR of yours.
3. **Explore like a power user**, with the existing harness
   (`packages/desktop/e2e/harness.ts`; read `docs/releases.md`, "User
   journeys"). Try paths no journey covers: many chats and projects, long and
   odd titles, quick switching, sends while a turn runs, stop then send, rename
   and archive from search, a reload or restart mid-turn, moving a chat
   between this computer and the cloud, picking models in several chats. Use a
   messy seeded store: start from the messy-store journey and its seeding
   helpers (`packages/desktop/e2e/many-chats.ts`) when they exist, else seed
   with the harness's own calls. Write your probes as journey files named
   `packages/desktop/e2e/journeys/nightly-*.e2e.ts` and run one at a time:
   `pnpm e2e:desktop nightly-<name>`. Each run starts its own local stack.
   Journeys use the scripted model: never call a real model, never use a key.
4. **A real problem becomes one failing journey.** Only for something a
   person would see as broken (no effect, wrong chat or model or place, lost
   message, error screen or toast, a page error). Not for slowness within the
   journeys' timeouts or for a harness mistake of yours.
   - Check open PRs labelled `nightly-qa` and open issues first; never open a
     duplicate.
   - New branch from `origin/main`: `nightly-qa/<yyyy-mm-dd>-<short-name>`.
   - One journey file, written the way `docs/releases.md` asks: a short story
     of what the person does and sees, failing for the reported reason. Plain
     `test` (it is expected to fail until fixed); no fix in the PR.
   - Commit (the checkout's identity is the Actions bot; do not change it),
     push the branch, then
     `gh pr create --draft --label nightly-qa --base main` with a title naming
     the problem and a body of 3 to 6 lines: the steps, what happened, what
     should happen, the command that reproduces it.
   - At most 3 PRs a night. Go back to `main` before the next probe.
5. **The summary.** At most 12 short lines in plain words, written to
   `summary.md` in the folder the prompt names: what you tried, what you
   found (with PR numbers), and what you would try next. The workflow posts it.
6. **Never**: push to `main`, merge, deploy, release, touch production, print
   or echo a secret or token, change workflows or settings, use an API key, or
   commit your exploratory `nightly-*` files to `main`. No emojis. Do not name
   other products.

## Tested

- `src/domain/nightly-qa-summary.test.ts`: the morning comment (Pacific date,
  suite counts, a skipped or silent agent, the PR list, the length cap).
- The workflow itself runs only on GitHub; the first manual run is the check.
