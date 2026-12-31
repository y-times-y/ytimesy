# PR and issue collaboration inside ytimesy

The workspace inspector's **Pull request** and **Issues** tabs use the selected repository. Repository tables use slim state filters, classic GitHub state icons, and Radix scroll rails. Open a row to work on it without opening GitHub; use the back control to return to the table. Issues' linked PR buttons open the PR inspector in the app.

## Available actions

- PR conversation: write a comment; edit or delete your own conversation and inline comments; reply to code threads; resolve and unresolve threads.
- PR files: use the line-number buttons (including by keyboard) to post a single comment or gather comments into a review. **Suggest change** inserts GitHub's suggestion syntax for a new-side line. Submit a comment review, approval, or change request. Authors cannot approve or request changes on their own PRs. A change request needs a summary. If the head changes while a review has pending comments, submission stops until the user discards those comments and reviews the new diff.
- PR management: edit title and description, request or remove reviewers, change assignees and labels, mark a draft ready, close/reopen, and explicitly confirm a merge of the reviewed head. GitHub remains authoritative for branch protection and supported merge methods.
- GitHub Actions checks: open the complete job log, rerun one finished job, or rerun the failed jobs of each failed workflow. Other CI providers' checks still show their status and an optional provider link; they have no GitHub Actions rerun API.
- Issues: filter, read, create, edit title/description, label, assign, comment, edit/delete your own comments, close as completed/not planned, and reopen. **Start chat** opens a new normal ytimesy thread whose first message includes the issue and asks for a PR closing it. **Review with ytimesy** likewise starts a new PR review thread instead of continuing the currently open chat. These use the normal model selection, admission, and workspace preparation paths.

## GitHub permissions

These actions use the signed-in user's GitHub App user token, not the installation bot identity. Both the user and the App must be allowed to access the repository. Mutations recheck repository authorization rather than using the short-lived read cache; API mutations also require the app origin and validated JSON input. Review-thread node IDs and comment IDs are checked against the selected item before changing them.

The App requires **Pull requests: write**, **Issues: write**, and **Actions: write** (which includes the log read permission), in addition to its existing contents/metadata/checks permissions. `scripts/setup-github-app.mjs` requests these for new registrations. Changing the manifest does **not** update an existing App: the App owner must enable Issues/Actions write in the App settings and installation owners must approve the new grant once. A missing write permission is shown beside the failed action rather than represented as success. No settings or installations are changed automatically by this PR.

## Verification

The credential-free browser fixture mounts the actual PR/issue components with explicitly simulated GitHub responses. It does not mount the authenticated application server, send GitHub requests, or start agents:

```sh
pnpm exec vite --config tests/fixtures/github-collaboration.vite.ts
```

Open `http://127.0.0.1:3101/tests/fixtures/github-collaboration.html`. With the shared desktop Chrome running on port 9222, run:

```sh
node --import tsx scripts/smoke/github-collaboration.ts
```

The smoke test covers the tables/search, comments/replies, resolution, an inline suggestion included in a submitted review, approval/change-request reviews, CI logs/reruns, title/reviewer/assignee/label changes, PR/issue close/reopen, linked-PR navigation, issue creation and 320px overflow. `tests/fixtures/github-collaboration.flow.json` records the UI surfaces for PR evidence. These are component-level simulations, **not** a live GitHub or model-run proof. Real provider verification requires configured OAuth secrets, a connected user token, and an installation with the permissions above.

No database migration, new dependency, deployment, harness change, or public npm publication is needed.

## Pull requests from an agent's thread (2026-11-27)

A chat's machine holds no GitHub secret; `git` and `gh` there go through the edge (next section). Every agent prompt carries `PULL_REQUEST_INSTRUCTIONS` (`src/domain/pull-request-tools.ts`, under 450 characters): GitHub is connected, `gh` works, never ask for a token, push the branch, the pull request is opened automatically. There is deliberately no pull request tool (each tool definition costs tokens on every turn). The end-of-turn handoff (`finishPullRequestHandoff`) opens or updates the draft pull request and writes its link into the transcript and the pull request chip; `archive_thread`'s check closes a stale open pull request. `src/domain/pull-request-instructions.test.ts` fails when other model-facing text teaches `gh auth`, `GH_TOKEN` or asking for a token. Closing stale pull requests, and opening one as the App when the user has no GitHub connection, need the App's **Pull requests: write**.

## `gh` in a cloud thread (2026-12-31)

The real `gh` works in a cloud thread and in its terminal, and no GitHub token is on the machine.

- **On the machine** (`src/domain/machine-gh.ts`): git's setup also writes `~/.ytimesy-git/gh` and links it at `/usr/local/bin/gh`, ahead of the real one (a `gh` someone installed there themselves is left alone). It starts the real `gh` with a private socket (gh's own `http_unix_socket` setting) and passes each request to the edge at `/git/-/gh/...` with the thread's short-lived machine token, the one plain git uses. When the token goes, so does the access. If `GH_TOKEN` or `GITHUB_TOKEN` is set, the real `gh` runs untouched.
- **At the edge** (`src/server/edge/machine-gh.ts`, rules in `src/domain/github-cli-policy.ts`): everything is refused unless listed. The repository must be one of the project's, and the person must still see it.
- **Reads** use an installation token GitHub itself limits to the project's repositories, read-only. GraphQL can walk from a repository to its owner's others, so this limit, not our reading of the query, is what keeps other private repositories out. Public GitHub content stays readable through GraphQL and search.
- **Changes** use the person's own GitHub App user token, so they appear as them. A GraphQL change must be on the list, everything it names is looked up and must belong to the project, and it may read back only what it changed.
- **Allowed**: view, list, create, edit, comment, review, close and reopen pull requests and issues; labels, assignees, reviewers, milestones; checks, run logs, reruns and cancelling a run.
- **Only with "Allow pushes without asking"**: merging, auto-merge, updating a pull request's branch and starting a workflow by hand. Otherwise the refusal points to `git push` and `request_push_approval`.
- **Always refused**, with one sentence saying why: settings, secrets, variables, webhooks, keys, collaborators, environments, rules and branch protection; releases and tags; files, commits and branches (those go through git); deleting anything; other repositories; project boards.
- **Read-only subagents** get no machine token, so no `gh`; the edge also refuses any change from one.

The GitHub App needs **Pull requests: write**, **Issues: write** and **Actions: write**. An installation that has not approved Issues or Actions still works for the rest.
