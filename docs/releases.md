# Releases

Three things ship from this repository. Each is released from `main` only,
after CI is green on the commit, and each waits for a person's approval before
anything reaches users. `scripts/release-preflight.ts` enforces the shared
rules; the workflows below call it first.

| | Web app | Desktop app | CLI (`ytimesy` on npm) |
|---|---|---|---|
| Started by | Actions > Deploy origin (or Production deploy) | tag `desktop-v<version>` | tag `cli-v<version>` |
| Checked first | commit on main, CI green on it or on a pull request that tested exactly the same files | the same, plus: version newer than the last published, changelog section written | the same, plus: version equals `package.json`, newer than npm's |
| Tested | boot check and origin tests | unit tests, the user journeys (`e2e`), the app started from sources and again from the packed app | CLI tests, then the packed tarball installed and run |
| Approval | `production` environment | you publish the draft release, then run Desktop > promote | `npm` environment |
| Reaches users | servers swap one at a time | when promoted: installed apps update themselves | `npx ytimesy` at once |
| Undo | automatic: the after-deploy check rolls back a deploy that fails its live paths (docs/after-deploy-check.md); the workflow also puts the pointer back if the release is rejected | Desktop > promote with the previous version | never replaced: publish the next version, `npm deprecate` the bad one |

## Every pull request

`.github/workflows/ci.yml` runs on every pull request and every push to main:
lint of the touched files, types (reported only until main is clean), the test
suite through a ratchet, and the CLI packed and run. The ratchet
(`scripts/test-ratchet.ts`) fails on any failing test that is not listed
in `tests/known-failing.txt`. Fix a listed test, then delete its line; never
add a line to make a pull request pass.

A pull request runs the tests its changes reach through imports, and the ones
that read or run files themselves (`scripts/test-plan.ts`). It runs all of them when it touches
the database, sign-in, what keeps people's work, the dependencies or the tests'
setup. main runs all of them after each merge: a test that breaks there stops
the next deploy, and whoever merged fixes or reverts it first.

A green `check` records the exact files it tested (the artifact
`tested-tree-<tree>`). When main holds the same files after the merge, a web
deploy starts at once instead of waiting for main to test them again. When main
moved in between, the files differ and the deploy waits for main.

Make the `check` job a required status check on `main` (Settings > Branches)
so a red pull request cannot be merged.

### User journeys (`e2e`)

`.github/workflows/e2e.yml` runs the desktop app's user journeys
(`packages/desktop/e2e/journeys`). A pull request that touches `src/` or
`packages/desktop/` runs, on Linux (`e2e-linux.yml`, ubuntu under xvfb, 2
jobs), the core journeys (`packages/desktop/e2e/core-journeys.txt`) and every
journey it adds or changes: they are the gate. Pushes to main run all of them
on Linux (8 jobs), unless their pull request already ran all of them on exactly
these files (artifact `every-journey-<git tree>`). A run on main finishes; the
newest push waits for it. The nightly run has them all on macOS too, and a desktop
release runs the short set on macOS before its draft is made (`e2e-mac.yml`). A pull request that
changes the harness, these workflows or the dependencies runs all of them too.
Another journey can therefore break after a merge: whoever turns `main` red
fixes or reverts it first. A journey that needs a real macOS (Keychain, Dock, native menus,
signing, launchd) carries `@mac` in its name; `E2E_SET=linux|mac|all` picks the
group (`packages/desktop/e2e/journey-set.ts`). None is tagged yet. The job
named `linux-journeys` is the result on a pull request and on main; `e2e` is the
result of a run with Mac journeys. Linux setup is in
`docs/linux-journeys.md`. Each journey is a short test of what a person does and sees, in the real
app built from the commit (hidden), against the local stack with a scripted
model. Run them locally with `pnpm e2e:desktop` after
`YTIMESY_TARGET=cloudflare pnpm build` and `(cd packages/desktop && pnpm build)`
(Docker for the throwaway database; nothing is left behind).

Fast re-check of a fix (one runner, only the named journeys, no plan job or unit tests; merging still needs the normal full run): `gh workflow run e2e-linux.yml --ref <branch> -f files="working-thread mods-parts"`. What failed in a run, grouped by error, without reading logs: `pnpm ci:failures <run-id|pr-number|branch>`.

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

Make the `linux-journeys` job a required status check on `main` too.

Every night `.github/workflows/nightly-qa.yml` runs the whole suite on the
latest main, then an agent that explores and opens draft PRs with failing
journeys ([Nightly QA](nightly-qa.md)).

## Web app

1. Merge the pull request. No need to wait for CI on main: the deploy does when
   it must.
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
2. After it merges: `git tag desktop-v<version>` on main and push the tag. The
   green result of a pull request that tested exactly these files counts;
   otherwise the preflight waits for CI on main. The preflight job runs before the signed build and fails
   fast if anything is missing. A version waits for the short set of user journeys on a Mac (`core-journeys.txt` and `release-journeys.txt` in `packages/desktop/e2e`; 0.2.0 for all of them); all of them run each night on a Mac and on Linux for each merge, so look at those runs after publishing. The journeys run on the tagged sources;
   no draft release is made unless they pass. A Mac job GitHub found no Mac for is
   asked for again by itself, twice at most; the run then ends red although the
   draft is there, so look at the draft. (They cannot run against the
   packaged app itself: an installed build ignores the development hooks that
   hide its window and answer its native recovery-key and folder dialogs. The
   packaged app gets the smoke test.)
3. Check the draft release: install it on a Mac, open a chat, read the notes.
   Nobody has it yet at this point.
4. Publish the release, then Actions > Desktop > promote. Installed apps
   update from then on (`stable` reaches everyone, `beta` only
   early access; a suffix such as `-beta.5` is for early access).

## CLI

1. A pull request sets `"version"` in `packages/ytimesy-cli/package.json`.
2. After it merges and CI is green: `git tag cli-v<version>` on main and push
   the tag.
3. **CLI release** checks, tests and packs it, then waits for approval in the
   `npm` environment and publishes that exact tarball.

One-time setup: Settings > Environments > `npm`, yourself as a required
reviewer, and the secret `NPM_TOKEN` (an npm automation token that may publish
`ytimesy`).
