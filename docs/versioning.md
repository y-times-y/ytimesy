# Versioning

Status: in use. v0.0.1 to v0.0.11 were tagged retroactively on 2026-11-24; v0.0.12 to v0.0.17 were added on 2026-12-08.

## Current version estimate

**v0.0.17** (milestone 17, 2026-12-08; main tip da34a1cf).
Confidence: medium. Order and dates come from commit messages and dates; what counts as a
milestone is a judgement. Splitting more finely gives about 18, merging more gives about 8.
Pace: 11 milestones in 73 days, about one every 6.6 days and about 200 commits each.

## Rules (pre-1.0)

- One version for the whole monorepo: the product version in `package.json` and the git tag.
- **Patch** (0.0.N): each milestone, meaning something a user would name: a new capability,
  route, integration or platform move. Milestones are numbered consecutively: v0.0.1, v0.0.2, ...
- **Minor** (0.N.0): only when the owner decides a new phase has begun (for example the desktop app
  shipping). Never automatic.
- Work that is not a milestone is not versioned; it is covered by the next release's notes.
- 1.0.0 is a deliberate decision by the owner.
- Packages that were published before the product was versioned (the CLI) keep their own line until the product passes them (see below).

## npm packages

`ytimesy` (packages/ytimesy-cli) is published as 0.0.0-stage (2026-11-01), 0.1.0 (2026-11-01),
0.1.1 (2026-11-02), 0.1.2 (2026-11-07); the repo's package.json says 0.1.1, so 0.1.2 was published
without a committed bump. npm versions cannot go down, so the CLI keeps its own 0.1.x line, which is
above the product version (v0.0.11). Decision (owner): the CLI is versioned separately until the
product version passes it. Release notes for each product version record the CLI version it ships
with, and the CLI's package.json is bumped in the same commit as any publish. The "never lower than a
package" rule applies from the time the product passes 0.1.x. The desktop app (Electron) has no
commits in this repository yet; it will take the product version when it lands.

## Milestone to version table

Hashes are the current main hashes (history was rewritten on 2026-11-24; do not use older ones).
The table is kept by hand; a new row is added when the owner names a milestone.

| Version | Date | Commit | Milestone |
|---|---|---|---|
| v0.0.1 | 2026-09-13 | 5aaa0308 | Sign-in, GitHub onboarding, Freestyle cloud VMs, first agent chat on Codex (first tag; first commit 2026-09-12 afabb045 is "hello world") |
| v0.0.2 | 2026-09-14 | d1e4be08 | Pull requests from the app, Claude and OpenCode harnesses, parallel chats |
| v0.0.3 | 2026-09-27 | ca092a27 | Multi-provider API models, reusable environments, Codex subscription on the shared harness (10-01, 16c05b18) |
| v0.0.4 | 2026-10-08 | 8fd1f0bc | Cloudflare runtime (workflows, Workers fa037d25, Durable Objects), Terminal-Bench evals, plugins and MCP, production deploy tooling (b10b7d05) |
| v0.0.5 | 2026-10-18 | 565f325c | Subagents and memory (abd0f088) |
| v0.0.6 | 2026-11-01 | e36d7fd5 | SuperGrok and Claude Code subscription routes, CLI and session import (a23f3372) |
| v0.0.7 | 2026-11-10 | 0162b378 | AWS runner boxes for Codex proxy and Claude Code |
| v0.0.8 | 2026-11-14 | bea64766 | Canvas |
| v0.0.9 | 2026-11-16 | a2ba013b | Y² super agent |
| v0.0.10 | 2026-11-17 | 1bf700bf | Public repository, MIT licence, CI |
| v0.0.11 | 2026-11-19 | 2368be61 | Y² thread messaging |
| v0.0.12 | 2026-11-30 | 6d6b99a5 | Less database and Worker load per chat: transcript tail, box calls on sockets, chat coordinator off Durable Objects |
| v0.0.13 | 2026-12-02 | 4b751de7 | The web app runs as a Node server on AWS behind a Cloudflare Tunnel, published from the settings the deploy computes |
| v0.0.14 | 2026-12-04 | 9f7e2765 | EC2 workspace hosts: wake on demand, scale to zero when quiet, admission by real memory and disk |
| v0.0.15 | 2026-12-05 | 9584c5ee | The 100 power user work: load harness, burst scale-out, new chats fall back to EC2 when Freestyle is full |
| v0.0.16 | 2026-12-06 | 6882b721 | Firecracker workspace hosts on Graviton bare metal, spot group with reclaim hold |
| v0.0.17 | 2026-12-08 | da34a1cf | Wake a host when Freestyle's disk is full, auth email through the edge Worker, sign-up hardening, onboarding polish |


Caveats: the exact production go-live date is not recorded in git (docs/production-launch.md was
still "behind Access" on 2026-10-14), so v0.0.4 includes the deploy tooling, not the go-live.
Several milestones landed on branches merged later; dates are commit dates of the first
commit that introduced the capability.

## Release process

Two kinds of tag, kept apart:

1. **Product versions**, annotated `vX.Y.Z`: patch for each milestone, minor only by owner decision (rules above). The owner approves each one; nothing is tagged on its own.
2. **Deploy tags**, `deploy-YYYY-MM-DD-<build>`: one per production deploy, created by the *Production deploy* workflow (`.github/workflows/release.yml`) after the deploy passes its smoke check. Each has a GitHub release whose notes list the pull requests since the previous deploy (`scripts/release-notes.ts`).

Production deploys:

- Start them from GitHub (Actions, Production deploy, Run workflow on `main`). The workflow runs the tests first, deploys, then tags and releases. The `production` environment can require a reviewer.
- A deploy from a laptop (`scripts/deploy-production-from-secret.ts`) still works, but then tag and release it by hand with `scripts/release-notes.ts`.
- A publish of the AWS origin stops if it would delete any origin setting that the computed env lacks. SSM keeps no history of a deleted value. Name the removal on purpose with `YTIMESY_ORIGIN_ALLOW_REMOVE=NAME,NAME` (the workflow's `allow_origin_removals` input).

CI (`.github/workflows/ci.yml`) runs on every pull request and push to `main`: lint of the touched files, types (reported, not blocking while main has 21 type errors), and tests through `scripts/test-ratchet.ts`, which fails on any failing test file not listed in `tests/known-failing.txt`.

Rules for people and agents:

- Tags and release commits use the checkout's configured identity; agents use `ytimesy-agent[bot] <328807657+ytimesy-agent[bot]@users.noreply.github.com>` with the `Co-authored-by` trailer.
- The GitHub App lacks the `workflows` permission, so a change under `.github/workflows` is pushed by the owner.
- Nothing is tagged, pushed or published without the owner's explicit approval.
