# Quiet failures

When a person's action has no effect, the app reports it, so bugs are found
without anyone hunting for them. Web and desktop both report (the desktop's
pages are the same pages). Decision: the owner, 2026-12-12.

## What is reported

| Kind | When |
|---|---|
| `no-effect` | A control is used and its effect is not seen in its time (below). |
| `send-undelivered` | A send shows in the chat, but 40 s later it is still marked sending or was taken back out of the chat: its chat or computer never took it (the page marks a send stalled at 30 s). Not told when another chat is open by then. |
| `state-mismatch` | The open chat shows another model or place than the one held, for 4 s. Place: the toggle above the composer against the sidebar row's computer mark (the server's and the computer's chat list). Model: the composer's model against the chat's own model as its view names it, with no pick of the person's waiting and no turn running. |
| `error-toast` | A toast of the error type, or one whose words say something failed. |
| `page-error` | An uncaught error or rejected promise after the page loaded. |

Controls watched and their time (`src/features/app/quiet-failure-watch.ts`):

| Control | Effect looked for | Time |
|---|---|---|
| `model-pick` | the composer's model shows the choice | 3 s |
| `place-toggle` | the choice is active, "Moving…", a folder list, a toast, or an error line | 15 s |
| `archive` | the chat's row leaves the sidebar | 6 s |
| `rename` | the row shows the new title | 6 s |
| `send` | the message shows in the chat (then delivery, above) | 6 s |
| `stop` | Stop goes away | 15 s |
| `new-chat` | a new chat's composer opens | 4 s |
| `attach` | a file tile or an attachment error shows | 5 s |

A disabled Send and a slash command are not watched (both show their reason).
An error toast or page error within 10 s of a control names that control.

### The desktop app's own processes

The desktop app also reports its own failures, from every process
(`packages/desktop/src/app-quiet-failures.ts`). The main process does not send
them itself: it hands them to the app's page (`onQuietFailure`), which reports
them like its own, so the same consent, limits and signed-in session apply.
Kept in the app, at most 50, until a page listens (a crashed page's failure is
reported by the next page).

| Kind | When | `control` | `field` (typed reason) |
|---|---|---|---|
| `main-error` | An uncaught exception or unhandled rejection in the main process, or a native child process gone | `none` | `uncaught-exception`, `unhandled-rejection`, `child-process-gone` |
| `renderer-gone` | The page's renderer process died | `none` | Electron's reason: `crashed`, `oom`, `killed`, `abnormal-exit`, `launch-failed`, `integrity-failure`, `memory-eviction` |
| `worker-error` | The local runner (the worker that runs chats on this computer) errored, exited unexpectedly, or left a rejection unhandled | `none` | `worker-error`, `worker-exit`, `unhandled-rejection` |
| `turn-failed` | A turn on this computer ended in an error | `none` | none (`errorClass` only) |
| `tool-failed` | A tool call of a turn on this computer failed, once per call | the tool, from a fixed list (`tool:run_code`, `tool:agent`, `tool:bash`, `tool:command`, `tool:file-change`, `tool:mcp`, `tool:browser`, `tool:other`, ...) | `timeout`, `aborted`, `denied`, `not-found`, `permission`, `network`, `invalid-input`, `exit-nonzero`, `error` |

`routeKind` is the process (`desktop:main`, `desktop:renderer`,
`desktop:runner`) instead of a page route. A tool's reason is read from its
output on the computer (`quietToolReason`); the output never leaves. A plugin's
or MCP server's own tool name is never sent (`tool:other`, `tool:mcp`). The
app also limits these before the page does: the same failure once a minute,
30 a minute in all. `exit-nonzero` is a command that ran and exited non-zero
(a failing test): the agent's work, stored but not counted as an error per
release.

## The event and its redaction

One schema, used by the page to build the event and by the server to check it
(strict: an unknown field is a 400), in `src/domain/quiet-failure.ts`:

`kind`, `control` (the list above, or `none`), `field` (`model`, `place`),
`errorClass`, `build` (the build id), `client` (`web` or `desktop`),
`clientVersion` (the desktop app's version), `routeKind`.

- **What was attempted** is a control's name from a fixed list. A word outside
  the list becomes `none`.
- **routeKind** is the path with every id collapsed (`/projects/:x/thread/:x`),
  the same scrubber as crash diagnostics; no query, no hash.
- **errorClass** is the class name only (`TypeError`), never the message. A
  name that is not a plain class name becomes `Error`.
- **Never sent**: message text, file paths, chat titles, ids, toast text, the
  error message. The page reads typed text, titles and toast words only to
  look for the effect; they stay in the page (tests: `quiet-failure.test.ts`,
  and every journey checks the stored row).
- The server keeps a person as a hash of their user id (`reporter`), for the
  hourly limit and the count of people; never the id.
- Only while the person's usage-report choice allows it (the same choice as
  analytics: "Share usage and crash reports" in the desktop app, opt-in there;
  the region's rule on the web). Signed-out visitors report nothing.

## Where it is stored

The main database, table `quiet_failure_event`
(`supabase/migrations/20261212140000_quiet_failure_event.sql`). Crash
diagnostics use D1, which the Node origin that now serves the app cannot
reach; the main database is reached by every server that serves the app (the
Worker through Hyperdrive, the origin through its pool). The route is
`POST /api/quiet-failures` (`src/routes/api/quiet-failures.ts`).

- **Limits**: 5 events per request, 4 KB; 30 per person an hour and 5,000 in
  all an hour (429 past them); in the page, the same failure once a minute and
  20 per page load.
- **Retention**: three days. Rows older are deleted by 1 in 50 writes and by
  every daily summary.
- Bookkeeping never blocks the user: a failed store is logged and answered 204.

## The daily summary

`.github/workflows/quiet-failures-summary.yml` runs at 08:00 Pacific
(standard time) and `scripts/quiet-failures-summary.ts` posts the last 24
hours, by kind, control or field, client and build (count and people), as a
comment on the open issue labelled `quiet-failures`, and keeps the issue's
body on the latest table. The first run makes the label and the issue.
`--dry-run` prints the comment instead.

It reads `GET /api/quiet-failures?hours=24` with a bearer token; the route
answers 404 without the server's matching setting.

## Per release (desktop)

`GET /api/quiet-failures?view=releases&hours=72` (the same token) answers the
desktop's health per version over the window
(`summarizeDesktopReleases`): its quiet failures by kind (all kinds, except
`tool-failed` with `exit-nonzero`) and its **active users**, the people whose
paired computer (`local_device`, whose `version` and `last_seen_at` the app's
heartbeat refreshes) was seen on that version. No new table. The daily summary
adds this table ("Desktop releases (errors per active user)").

Caveats: only people who allow usage reports send quiet failures, while every
paired computer counts as active, so the absolute rate is low; the gate only
compares versions with each other over the same window, where that cancels
out. A computer counts for the version it was last seen on.

### The release gate

The Desktop workflow's `promote` runs `scripts/desktop-release-gate.ts`
before it copies any feed file. It compares the version being promoted with
the version the channel serves now (its `latest-mac.yml`) over the last 72
hours (`desktopReleaseGate`, `src/domain/desktop-release-health.ts`):

- **Clearly worse** (refused, the job fails): errors per active user at least
  1.5 times the served version's **and** at least 0.5 more per user, in all or
  in any one kind with at least 5 errors on the new version.
- **Inconclusive** (not blocked, a warning): fewer than 20 active users on
  either version. A version nobody has run yet (promoted to its first channel)
  is always inconclusive; the gate bites once a version has users, such as a
  beta going to Stable.
- **Pass**: not clearly worse; a rollback (an older version) and the version
  already served always pass.
- **Override**: the workflow's `override` input promotes a refused version
  anyway and says so in the job's summary.
- Without `QUIET_FAILURES_SUMMARY_TOKEN` (or a route that does not answer) the
  gate refuses, unless overridden: an unread gate is not a pass.

## Setup (owner, once)

1. Apply the migration with the usual migration flow (PLAN.md, Supabase).
2. Make a token and its hash:
   `openssl rand -hex 32` (the token), then
   `printf %s '<token>' | shasum -a 256` (its hash).
3. Server setting `QUIET_FAILURES_SUMMARY_TOKEN_SHA256` = the hash, in the
   web settings of production (infra secrets file, `web` section, and the
   origin's settings).
4. Repository secret `QUIET_FAILURES_SUMMARY_TOKEN` = the token
   (Settings > Secrets and variables > Actions). Optional variable
   `QUIET_FAILURES_URL` when the app is not at https://ytimesy.com. The
   release gate in the Desktop workflow's promote reads the same secret.

Until then reports are dropped quietly (the table is missing: logged, 204) and
the summary job only warns.

## Tested

- Unit: the event and its redaction, the server's schema, the toast and model
  rules, the summary table (`src/domain/quiet-failure.test.ts`); each watcher
  with a working and a broken control (`quiet-failure-watch.test.ts`); the
  reporter's consent, limits and payload (`quiet-failure-report.test.ts`); the
  store's limits, hashing and pruning (`src/server/adapters/quiet-failures.test.ts`);
  the route (`src/routes/api/-quiet-failures.test.ts`); the app's own failures,
  their reasons, limits and keeping (`packages/desktop/src/app-quiet-failures.test.ts`)
  and the page's relay (`src/features/app/quiet-failure-app.test.ts`); the
  per-release query on Postgres (`quiet-failures-releases.sql.test.ts`); the
  release order, table and gate (`src/domain/desktop-release-health.test.ts`).
- Journeys (`packages/desktop/e2e/journeys/quiet-failures.e2e.ts`), one per
  kind, in the real app against the local stack: a control broken on purpose
  is stored and the same control working is not; each stored row is checked
  for ids and text.
