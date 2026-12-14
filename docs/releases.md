# Releases

Three things ship from this repository. Each is released from `main` only,
after CI is green on the commit, and each waits for a person's approval before
anything reaches users. `scripts/release-preflight.ts` enforces the shared
rules; the workflows below call it first.

| | Web app | Desktop app | CLI (`ytimesy` on npm) |
|---|---|---|---|
| Started by | Actions > Deploy origin (or Production deploy) | tag `desktop-v<version>` | tag `cli-v<version>` |
| Checked first | commit on main, CI green | the same, plus: version newer than the last published, changelog section written | the same, plus: version equals `package.json`, newer than npm's |
| Tested | boot check and origin tests | unit tests, the user journeys (`e2e`), the app started from sources and again from the packed app | CLI tests, then the packed tarball installed and run |
| Approval | `production` environment | you publish the draft release, then run Desktop > promote | `npm` environment |
| Reaches users | servers swap one at a time | when promoted: installed apps update themselves | `npx ytimesy` at once |
| Undo | automatic: the after-deploy check rolls back a deploy that fails its live paths (docs/after-deploy-check.md); the workflow also puts the pointer back if the release is rejected | Desktop > promote with the previous version | never replaced: publish the next version, `npm deprecate` the bad one |

## Every pull request

`.github/workflows/ci.yml` runs on every pull request and every push to main:
lint of the touched files, types (reported only until main is clean), the test
suite through a ratchet, and the CLI packed and run. The ratchet
(`scripts/test-ratchet.ts`) fails on any failing test file that is not listed
in `tests/known-failing.txt`. Fix a listed file, then delete its line; never
add a line to make a pull request pass.

Make the `check` job a required status check on `main` (Settings > Branches)
so a red pull request cannot be merged.

### User journeys (`e2e`)

`.github/workflows/e2e.yml` runs the desktop app's user journeys
(`packages/desktop/e2e/journeys`) on every pull request that touches `src/` or
`packages/desktop/`, on pushes to main, and before a desktop release's draft is
made. Each journey is a short test of what a person does and sees, in the real
app built from the commit (hidden), against the local stack with a scripted
model. Run them locally with `pnpm e2e:desktop` after
`YTIMESY_TARGET=cloudflare pnpm build` and `(cd packages/desktop && pnpm build)`
(Docker for the throwaway database; nothing is left behind).

**The rule: every bug a person reports in the app gets a journey that fails
first, then the fix. A fix is not done until its journey passes in CI.** A
unit test or a one-off proof script is not enough on its own: it never runs
again.

- Write the journey before the fix and see it fail for the reported reason.
- When the fix is in another pull request, mark the journey `test.fails` with
  `knownBugJourney` (harness.ts), naming the bug and linking the pull request.
  Only the bug's own check (`bugCheck`) counts as the expected failure; any
  other error turns the run red. Once the fix lands the journey passes,
  `test.fails` turns red, and the person who merged the fix switches it to
  `test` in the same or the next pull request.
- Never mark a journey `test.fails` for anything but a named, open bug, and
  never retry a journey to make it pass: a flaky journey is a bug of the
  journey or of the app.

Make the `e2e` job a required status check on `main` too.

#### Against the packaged app

Some bugs exist only in what people install: a module the esbuild bundles
leave behind, a file the asar does not carry, a path that exists only next to
the sources. So the journeys also run against the packaged app, built exactly
as for release (electron-builder with asar and fuses, the same bundles; the
release zip itself, unsigned on a pull request):

- `packages/desktop/e2e/packaged.ts` copies the release app (a `.app` or the
  release `.zip`) into a throwaway folder and marks the copy with a file in its
  resources (`ytimesy-test-copy`). Only a marked copy opens the development
  hooks that hide its window and answer its native dialogs; an installed app
  keeps them closed (`dev-hooks.ts` `hooksClosed`), no environment variable
  opens them, and the release workflow fails if an installer carries the mark.
- `E2E_APP=<the program it printed> pnpm e2e:desktop [journeys]` runs the
  journeys on that copy.
- Every desktop pull request (desktop.yml `packaged-journeys`): the core
  journeys (send, helpers and `run_code`, the local queue and stop, imports,
  the Super agent) on the build's own release zip.
- Every release tag (desktop.yml `release-e2e-packaged`): every journey on the
  tag's release zip, before the draft.

Locally: `(cd packages/desktop && pnpm build && CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec electron-builder --dir --publish never)`,
then `node --import tsx packages/desktop/e2e/packaged.ts packages/desktop/release/mac-arm64/ytimesy.app --out <dir>`.

Every night `.github/workflows/nightly-qa.yml` runs the whole suite on the
latest main, then an agent that explores and opens draft PRs with failing
journeys ([Nightly QA](nightly-qa.md)).

## Web app

1. Merge the pull request. Wait for CI on main (the deploy waits too).
2. Actions > **Deploy origin** > Run workflow on `main`. Use **Production
   deploy** instead when a Worker, its bindings or a setting changed
   (`docs/github-deploy.md`).
3. Approve it. It stops before deploying if CI is not green on that commit.
4. It finishes only after the new build answers and the after-deploy check
   passes: the test account signs in, sends, switches model, stops a turn, asks
   the Super agent and reloads on the live site. A path that fails twice rolls
   the deploy back by itself and opens a `deploy-check` issue
   (docs/after-deploy-check.md). Then try the thing you changed.

`skip_ci` deploys without the CI check. It is for an emergency fix when CI is
broken for an unrelated reason; say why in the pull request.

## Desktop app

`docs/desktop-release.md` has the detail. In short:

1. A pull request adds the `## [<version>]` section to
   `packages/desktop/CHANGELOG.md`.
2. After it merges and CI is green: `git tag desktop-v<version>` on main and
   push the tag. The preflight job runs before the signed build and fails
   fast if anything is missing. The user journeys run twice, on the tagged
   sources and against the packaged app the tag built; no draft release is
   made unless both pass (below).
3. **Required: the real-model smoke on the draft** (below). Do not publish a
   draft that has not passed it.
4. Check the draft release: install it on a Mac, open a chat, read the notes.
   Nobody has it yet at this point.
5. Publish the release, then Actions > Desktop > promote. Installed apps
   update from then on (a version with a suffix such as `-beta.5` goes to
   both the Stable and Beta feeds).

### The real-model smoke (required before publishing a desktop draft)

The journeys use a scripted model. Before a draft is published, one realistic
session runs on a real model, on the owner's Mac:

```
YTIMESY_TARGET=cloudflare pnpm build    # once per checkout: the local stack serves it
node --import tsx scripts/desktop-release-smoke.ts --release desktop-v<version>
```

- It downloads the draft's macOS zip and runs a **hidden throwaway test copy**
  of it (`packages/desktop/e2e/packaged.ts`): never the installed app, never
  the owner's profile, data or folders. Its own profile, HOME, project folder,
  local stack and database; its own ports (8731 and 8831, 19931; it stops if one is taken), never 9333, 3000 or
  3100.
- The model is real, through this Mac's own plan login, never an API key:
  `--login codex` (the default: a copy of the ChatGPT plan login,
  `~/.codex/auth.json`) or `--login claude` (the Claude Code CLI's own login;
  the CLI then keeps its usual session record under `~/.claude`). Tiny
  prompts, a few minutes of model time.
- The session (`packages/desktop/e2e/release-smoke/real-session.smoke.ts`), in
  one chat: two helpers started in parallel through `run_code`; a test command
  in the chat's worktree; an edit committed on the chat's branch (the
  project's own checkout untouched); a long-ish turn with a message queued
  while it runs; a turn stopped from Stop.
- It passes only with **zero** failure messages, failed tool calls, error
  toasts and page errors (the journeys' shared invariants), and prints a
  pass/fail line per step. On a failure the page's picture and text are kept
  in the folder it names.

`--app <ytimesy.app | zip>` runs another build; `--build` packages this
checkout first (unsigned). It is not a CI job: CI has no plan login.

## CLI

1. A pull request sets `"version"` in `packages/ytimesy-cli/package.json`.
2. After it merges and CI is green: `git tag cli-v<version>` on main and push
   the tag.
3. **CLI release** checks, tests and packs it, then waits for approval in the
   `npm` environment and publishes that exact tarball.

One-time setup: Settings > Environments > `npm`, yourself as a required
reviewer, and the secret `NPM_TOKEN` (an npm automation token that may publish
`ytimesy`).
