# Releases

Three things ship from this repository. Each is released from `main` only,
after CI is green on the commit, and each waits for a person's approval before
anything reaches users. `scripts/release-preflight.ts` enforces the shared
rules; the workflows below call it first.

| | Web app | Desktop app | CLI (`ytimesy` on npm) |
|---|---|---|---|
| Started by | Actions > Deploy origin (or Production deploy) | tag `desktop-v<version>` | tag `cli-v<version>` |
| Checked first | commit on main, CI green | the same, plus: version newer than the last published, changelog section written | the same, plus: version equals `package.json`, newer than npm's |
| Tested | boot check and origin tests | unit tests, the app started from sources and again from the packed app | CLI tests, then the packed tarball installed and run |
| Approval | `production` environment | you publish the draft release, then run Desktop > promote | `npm` environment |
| Reaches users | servers swap one at a time | when promoted: installed apps update themselves | `npx ytimesy` at once |
| Undo | the workflow puts the pointer back if the release is rejected; a bad one: deploy the previous commit | Desktop > promote with the previous version | never replaced: publish the next version, `npm deprecate` the bad one |

## Every pull request

`.github/workflows/ci.yml` runs on every pull request and every push to main:
lint of the touched files, types (reported only until main is clean), the test
suite through a ratchet, and the CLI packed and run. The ratchet
(`scripts/test-ratchet.ts`) fails on any failing test file that is not listed
in `tests/known-failing.txt`. Fix a listed file, then delete its line; never
add a line to make a pull request pass.

Make the `check` job a required status check on `main` (Settings > Branches)
so a red pull request cannot be merged.

## Web app

1. Merge the pull request. Wait for CI on main (the deploy waits too).
2. Actions > **Deploy origin** > Run workflow on `main`. Use **Production
   deploy** instead when a Worker, its bindings or a setting changed
   (`docs/github-deploy.md`).
3. Approve it. It stops before deploying if CI is not green on that commit.
4. It finishes only after the new build answers. Open the site and try the
   thing you changed.

`skip_ci` deploys without the CI check. It is for an emergency fix when CI is
broken for an unrelated reason; say why in the pull request.

## Desktop app

`docs/desktop-release.md` has the detail. In short:

1. A pull request adds the `## [<version>]` section to
   `packages/desktop/CHANGELOG.md`.
2. After it merges and CI is green: `git tag desktop-v<version>` on main and
   push the tag. The preflight job runs before the signed build and fails
   fast if anything is missing.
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
