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
(`packages/desktop/e2e/journeys`) in two tiers, listed in
`packages/desktop/e2e/tiers.json` (checked by `tests/e2e-tiers.test.ts`: a
journey file in neither tier, or an advisory entry without an owner, a reason
and ledger evidence, fails the suite).

- **Gate (blocks).** The stable journeys. A pull request that touches `src/` or
  `packages/desktop/` runs, on Linux (`e2e-linux.yml`, ubuntu under xvfb), the
  core journeys (`packages/desktop/e2e/core-journeys.txt`) and every journey it
  adds or changes, as far as they are gate journeys. Pushes to main run every
  gate journey (8 jobs). A pull request that changes the harness, these
  workflows, `tiers.json` or the dependencies runs all of them. The job named
  `e2e` passes when every gate job that ran passes.
- **Advisory (reported, never blocks).** The journeys that failed on Linux in the
  flake ledger window, each with an owner and its ledger line in `tiers.json`,
  and the 3 macOS shards (the `macos` entry of `tiers.json`: they were unstable
  in a different place every run until the cause is fixed). They run as their
  own jobs (`linux-advisory`, `journeys`) with `continue-on-error`, and the job
  named `e2e-advisory` prints "ADVISORY: not blocking" for each failed journey
  with its ledger line, in the run's summary. The macOS shards run on pushes to
  main, nightly (cron) and by hand. Before a desktop release (a tag) nothing is
  advisory: every journey, macOS included, blocks the draft.

Another journey can break after a merge: whoever turns `main` red fixes or
reverts it first. A journey that needs a real macOS (Keychain, Dock, native menus,
signing, launchd) carries `@mac` in its name; `E2E_SET=linux|mac|all` picks the
group (`packages/desktop/e2e/journey-set.ts`). None is tagged yet. Linux setup is in
`docs/linux-journeys.md`. Each journey is a short test of what a person does and sees, in the real
app built from the commit (hidden), against the local stack with a scripted
model. Run them locally with `pnpm e2e:desktop` after
`YTIMESY_TARGET=cloudflare pnpm build` and `(cd packages/desktop && pnpm build)`
(Docker for the throwaway database; nothing is left behind).

**Moving a journey between tiers, by ledger evidence only.** Read the evidence
with `pnpm ci:ledger [--runs 30] [--branch main]` (needs only `gh auth`): per
journey and platform the runs seen, failures, pass rate, the last failing run
id and its assertion line, then the same per shard (`mac shard 2`,
`linux-advisory shard 1`). It writes `.ci-ledger.json` (not committed) and
appends Markdown to `$GITHUB_STEP_SUMMARY` when that is set.

- A journey written with its fix starts in the gate: it passed on its own pull
  request. A new journey must be placed in `tiers.json`.
- Promote advisory to gate: 20 consecutive green finished main runs of that
  journey on its platform in the ledger. Move the entry in `tiers.json`; the pull
  request body quotes the ledger line.
- Demote gate to advisory: one deterministic red on its own (a re-run of that
  journey alone with `e2e-linux.yml files=...` fails the same way) or a failure
  in the ledger that no pull request in flight explains. Add the entry with an
  owner, a reason and the ledger line, and open the issue for the fix.
- **Failures are never retried to turn green.** No test retries, no re-run
  until it passes: the first failure's log and artifacts are the evidence. An
  advisory failure stays visible in the run's summary and in the ledger.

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

Make the `e2e` job (the gate) a required status check on `main` too. `e2e-advisory` is never required.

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
   fast if anything is missing. The user journeys run on the tagged sources;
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
