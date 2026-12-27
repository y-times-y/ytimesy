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
(`packages/desktop/e2e/journeys`). A pull request that touches `src/` or
`packages/desktop/` runs, on Linux (`e2e-linux.yml`, ubuntu under xvfb, 2
jobs), the core journeys (`packages/desktop/e2e/core-journeys.txt`) and every
journey it adds or changes: they are the gate. Pushes to main run all of them
on Linux (8 jobs) and on macOS (4 jobs), as does the nightly run, and a desktop
release runs the full macOS set before its draft is made. A pull request that
changes the harness, these workflows or the dependencies runs all of them too.
Another journey can therefore break after a merge: whoever turns `main` red
fixes or reverts it first. A journey that needs a real macOS (Keychain, Dock, native menus,
signing, launchd) carries `@mac` in its name; `E2E_SET=linux|mac|all` picks the
group (`packages/desktop/e2e/journey-set.ts`). None is tagged yet. The job
named `e2e` passes when every journey job that ran passes. Linux setup is in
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

Make the `e2e` job a required status check on `main` too.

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

### Version skew

Before either deploy builds anything, the **Version skew** job
(`.github/workflows/version-skew.yml`) runs the desktop app people have
installed against the web build about to ship. The released app is the newest
published `desktop-v*` release (betas count); it is built from its tag and
cached by tag, so only the first deploy after a desktop release builds it.
The stack, the harness and the web build are the deploy's commit; the app
the journeys drive is the released one (`E2E_APP_DIR`).

It runs the journeys that existed at the released tag and have not changed
since (`scripts/version-skew.ts journeys <tag>`): each says what the released
app already did, so a failure means the new website broke it. A failure stops
the deploy; the job summary names each failed journey and the artifacts keep
its screenshots. Fix the website (or keep the old contract) and deploy again.

`skip_skew` deploys without it, for an emergency only; say why in the pull
request. To run it by hand: Actions > **Version skew** > Run workflow.

## Desktop app

`docs/desktop-release.md` has the detail. In short:

1. A pull request adds the `## [<version>]` section to
   `packages/desktop/CHANGELOG.md`.
2. After it merges and CI is green: `git tag desktop-v<version>` on main and
   push the tag. The preflight job runs before the signed build and fails
   fast if anything is missing. An early access version waits for the short set of user journeys (`core-journeys.txt` and `release-journeys.txt` in `packages/desktop/e2e`), a stable one for all of them; main runs all of them on the same commit, so look at that run after publishing. The journeys run on the tagged sources;
   no draft release is made unless they pass. (They cannot run against the
   packaged app itself: an installed build ignores the development hooks that
   hide its window and answer its native recovery-key and folder dialogs. The
   packaged app gets the smoke test.)
3. Check the draft release: install it on a Mac, open a chat, read the notes.
   Nobody has it yet at this point.
4. Publish the release, then Actions > Desktop > promote. Installed apps
   update from then on (a version with a suffix such as `-beta.5` goes to
   both the Stable and Beta feeds).

## CLI

1. A pull request sets `"version"` in `packages/ytimesy-cli/package.json`.
2. After it merges and CI is green: `git tag cli-v<version>` on main and push
   the tag.
3. **CLI release** checks, tests and packs it, then waits for approval in the
   `npm` environment and publishes that exact tarball.

One-time setup: Settings > Environments > `npm`, yourself as a required
reviewer, and the secret `NPM_TOKEN` (an npm automation token that may publish
`ytimesy`).
