# Crash and error diagnostics

Built on Cloudflare (the account's Workers Paid plan), with no per-event vendor.
Decision: the owner, 2026-12-02 (no Sentry, no surprise bills). Design and
capacity background: [design/local-first-chats.md](design/local-first-chats.md),
"Diagnostics".

Status (2026-12-02): built and tested locally (miniflare D1 and R2, and a real
Electron on a local port). **Nothing is deployed.** The D1 database, the R2
bucket and the token secret do not exist in any Cloudflare account yet; the
config is staged (see "Deploying").

## What reports

| Surface | What it reports | Needs the person's choice |
|---|---|---|
| `desktop-main` | uncaught exceptions and unhandled rejections in the main process, `child-process-gone` (GPU, utility), failed updates, native crash minidumps | yes |
| `desktop-renderer` | `render-process-gone` (reason, exit code); the app page's own problems: a caught render error, a window `error` or `unhandledrejection`, a blank chat (see "The page's reports") | yes |
| `desktop-runner` | the local runner failing or stopping, failed local turns | yes |
| `web-worker` | the web Worker's unhandled exceptions, 5xx responses, failed turns | no (nothing user-derived leaves the server) |
| `edge` | the edge executor's caught exceptions, cron failures, failed turns | no |
| `web-browser` | reserved in the schema; **nothing reports it** (owner: browser reporting is out of scope for now) | would be the same choice |

The desktop's choice is "Share usage and crash reports": one plain switch in
Settings > Privacy (`replay-choice-setting.tsx`). It is **on by default** and
there is no card or question: the page records "allowed" at the first run
(`default-usage-choice.ts`, tested). Where the law asks first (the consent
tier `analytics`: the EU, EEA, UK, Switzerland, Turkey, South Korea, Quebec) it
stays off until the person turns it on, and a browser privacy signal keeps it
off. A choice already made is never overridden, and nothing is collected or
sent while it is off. The page's analytics client treats the app as an opt-in
place (`currentTier` in `client.ts`: no SDK start, no event, no first-touch
cookie before "allowed"), the diagnostics reporter queues and sends nothing
without it (tests: `diagnostics-reporter.test.ts`, `client.test.ts`), and the
crash reporter's `uploadToServer` is `crashUploadAllowed(sharing, token)` (off
with no choice yet, so a first launch in an opt-in region sends nothing). Session replay never runs in the app. Stored by the page as
`ytimesy.replay-consent` in localStorage). The main process reads it from the
app page after each page load and every 30 seconds, and saves the last value in
`diagnostics-consent.json` so it is known at start-up. Only an explicit
"allowed" sends; no choice yet counts as off. After the person turns sharing
off, an event or crash dump can still be sent for up to 30 seconds (the time
between looks), and nothing queued is kept: turning it off empties the queue.

## The event (the allowlist)

One schema, one scrubber, used by the app before anything leaves the computer
and by the Worker, which rejects anything outside it
(`src/domain/diagnostics-event.ts`; the Worker uses a strict schema, so an
unknown field is a 400).

`surface`, `type` (`error`, `crash`, `child-process-gone`, `update-failed`,
`runner-failed`, `chat-blank`), `appVersion` (the desktop version, or the Worker's build id),
`os.family` and `os.version`, `arch`, `errorClass`, `frames` (at most 8: file,
line, column, function name), `route`, `reason`, `exitCode`, `processType`,
`chatKind`, `action`, `folder`, `installId`, `timestamp`, `count`.

How each field is kept content-free:

- **errorClass**: the error's class name only, and only if it is `Error`,
  `NonError`, or a name ending in `Error` or `Exception`. A message, a key or a
  sentence put in `name` becomes `Error`. A local turn that finds no login on
  the computer reports `<Provider>LoginMissingError` (the app did not list that
  login as connected) or `<Provider>LoginLostError` (the app listed it as
  connected, yet the runner held none): the provider and that one fact, no text.
- **frames**: only our own code. The home folder becomes `~` and any frame that
  is not inside our bundle (an absolute path with no `app.asar`, `/dist/`,
  `/src/` or `/assets/` marker, `node_modules`, Node internals, other origins)
  is dropped. What remains is the path inside the bundle (`dist/main.cjs`).
- **route**: only words from our own route tree are kept; every other segment
  becomes `:x`; no query, no hash, at most 4 segments.
- **reason** and **processType**: fixed lists (Electron's reasons); anything else
  becomes `other` or `unknown`.
- **chatKind** (`cloud`, `local-first`, `local-only`, `imported`, `unknown`) and
  **action** (the last thing done in the chat view, by name: `open-chat`,
  `new-chat`, `send`, `stop`, `queued-remove`, `queued-edit`, `queued-send`,
  `reload-chat`, `none`): fixed lists (`src/domain/renderer-report.ts`); a word
  outside them is left out.
- **folder**: a project folder that did not open at the first look, on
  `runner-failed` events only: the outcome, what each look found (`probe`,
  `look`, `retry`, `git`: an error code or a word from fixed lists), whether the
  app opened that folder before, and the milliseconds taken. Never the path or
  the folder's name. `FolderLookRetriedError` is a first look that failed on a
  folder a later look opened (the turn went on); `FolderRefusedError` is one that
  stopped the turn. The web Worker must be deployed with this field before a
  desktop release that sends it.
- **installId**: a random UUID made on the first run and stored in the data
  folder. Not the account id, not the computer's name.
- Size: at most 8 KB per event, 10 events and 40 KB per request.
- **A stalled send**: a send the app's runner did not answer within 10 seconds
  (the page then sends through the server) is one `runner-failed` event with the
  class `<Provider>SendStalledError`: the route's provider, no id and no text.

**Never collected:** an error or exception message (it can carry chat content),
a URL with a query or credentials, a request or response body, page text or
breadcrumbs, environment values, file names or contents, the account, the
computer's name, an IP address (the Worker sees it for rate limiting and keeps
only a hash of it, in a rate-limit counter that is deleted after about two hours).

Fingerprint: `hash(error class + top 3 own frames + surface + major version)`.
A frame counts by file and function name (file and line when it has no name);
an event with no frames uses its type, reason and process type instead, and its
chat kind and action when it has them (so a blank chat is one issue per kind
and action).

### The page's reports

The app page (the renderer) reports three things through the desktop app
(`ytimesyDesktop.diagnostics.report`, `src/features/app/renderer-diagnostics.ts`):

- a render error caught by the chat view's own error boundary (the person sees
  "This chat hit a problem. Reload chat" in the chat's place, never an empty
  pane);
- window `error` and `unhandledrejection` events;
- a **blank chat** (`chat-blank`): a chat is selected and, for three seconds,
  neither its transcript nor its composer is on the page, or the view shown is
  not that chat's. One event per chat per page load, with the chat's kind and
  the last action's name; the page then reads the chat again once.

What leaves the page is an error class, the stack's frame lines (a stack's
message line is dropped in the page already), the path, and the two words. The
main process accepts it from app pages only, takes words from the fixed lists,
cuts the stack to frame lines again, limits it to 20 a minute, and builds the
event with the same scrubber as everything else: the path becomes a route name
(`/thread/:x`) and only frames of our own bundle survive. Like every event it
is always written to the local log and is queued and sent only while the choice
is "allowed". The same problem is reported once per page load, at most 20 per
page.

An app older than this method has no `diagnostics` on its bridge: its pages
report nothing. A plain browser reports nothing either (`web-browser` stays
reserved): the ingest already accepts that surface, and what is missing is a
browser reporter (an install id kept in the browser, the token and ingest
calls, the same choice read from `ytimesy.replay-consent`); see "What reports".

Deploy order: the Worker's schema is strict, so the web Worker must be deployed
with `chat-blank`, `chatKind` and `action` before a desktop release reports
them; an older Worker answers 400 and the app drops those events.

### Minidumps are the exception

Electron's crash reporter uploads a native minidump. A minidump is a snapshot of
the crashed process's memory, **so it can contain text that was in memory, chat
content included.** It cannot be scrubbed. That is why it is behind the same
choice as everything else, kept for 30 days only (R2 lifecycle rule), and
readable only with the account's own Cloudflare credentials (there is no route
that serves a dump). The first-run choice names this: the visible line is "Counts and
crash reports." and its tooltip says a crash report can include a memory
snapshot with chat text (`usage-choice.tsx`). The desktop uploads dumps
only while sharing is on; with it off, nothing is uploaded and no dump is kept
by the upload path. The crash reporter adds no extra parameters.

## Local log (always)

The app keeps the last 100 events in `diagnostics-log.json` in its data folder,
whatever the choice. It never leaves the computer by itself. **Help >
Diagnostics** shows the recent ones (time, surface, type, class, reason) and
saves the whole log to a file the person picks. No renderer code is involved.

## Ingest

All routes are in the web Worker (`src/server/diagnostics/`), answered before the
app renders:

- `POST /api/diagnostics/token` with `{installId}` gives this month's token.
- `POST /api/diagnostics/ingest` with `{events: [...]}` (header
  `Authorization: Bearer <token>`, `x-ytimesy-install: <id>`).
- `POST /api/diagnostics/minidump?install=&token=&v=&surface=` (Electron's
  multipart upload, at most 2.5 MB). Stored in R2 at
  `minidumps/<day>/<install>-<id>.multipart` and counted as one crash for its
  surface and version. The token is in the URL because the crash reporter cannot
  set headers.

Protection:

- **Token**: HMAC-SHA256 of install id and month with `DIAGNOSTICS_TOKEN_SECRET`,
  accepted for this month and the last. The Worker gives one to any install id
  that asks, so it proves "asked first", not identity. The real limits are below.
  Without the secret everything answers 503.
- **Limits** (D1 counters, one hour windows): per install 60 events and 40
  requests, 6 minidumps; the whole fleet 20,000 events and 500 minidumps; tokens
  6 per install, 30 per network, 3,000 in all. Over a limit: 429 with
  `Retry-After`.
- **Spend guard**: while the fleet's monthly or lifetime spend is at its cap
  (`fleetInfrastructureUsage`), ingest answers 503 and the app keeps its queue.
  A failed read of the guard does not stop reporting. Cached 60 s per isolate.
- Client surfaces only: a token cannot post `web-worker` or `edge` events, or
  events for another install.
- Server-side events (`web-worker`, `edge`) are written directly by the Workers
  and capped at 2,000 an hour.

## Reading it

The admin pages are server-rendered by the Worker, not a route of the app, so
they are not in any client bundle and `check:bundle` cannot see them:

- `/api/diagnostics/admin`: installs seen, active in 7 days, minidumps stored,
  and the issue list (fingerprint, surface, type, class and top frame, count,
  first and last seen, last version, last OS).
- `/api/diagnostics/admin/<fingerprint>`: own frames, counts per day and version,
  the last event as stored.

Owner only: the signed-in user must be in `YTIMESY_ADMIN_USER_IDS`
(`src/server/auth/infrastructure-admin.ts`, the same gate as the infrastructure
admin). Anyone else gets the plain 404. The pages send a CSP that allows no
script.

Source maps: not uploaded by any pipeline yet. The key layout is
`sourcemaps/<appVersion or build id>/<bundle file>.map` in the `diagnostics`
bucket (for example `sourcemaps/desktop-0.1.0/dist/main.cjs.map`). When such a
file exists the issue page shows each frame's original source position
(`source-map-lookup.ts`, tested). The desktop build already writes
`dist/main.cjs.map`; uploading it at release is the missing step.

Native minidumps are read offline with Electron's release symbols; Workers
cannot walk a minidump.

## Alerts

The owner is emailed through `alertOwner` (the same path as every other alert,
production or `YTIMESY_OWNER_ALERTS=true` only) for:

- a **new fingerprint** (at most 5 new-issue emails an hour);
- a **spike**: an issue reaching `DIAGNOSTICS_SPIKE_PER_HOUR` events in an hour
  (default 20), once per issue per hour.

The email has the surface, class, type, version, OS, top frame and the admin
link; no user data. Both use the `abandoned-turns` row kind with a `diagnostics:`
key prefix, so no migration is needed (see `owner-alerts.ts`).

## Retention

- Minidumps: 30 days (R2 lifecycle rule `expire-minidumps`, prefix `minidumps/`).
- Issues and installs: kept; per-day counts 90 days; per-hour counts and rate
  counters a few days (pruned on 1 in 200 requests).
- The app's local log: the last 100 events; the queue: at most 50 events.

## Capacity and cost (Cloudflare docs, fetched 2026-12-02)

Workers Paid includes 10M requests, 30M CPU ms, 10 GB R2 and 1M R2 writes, 50M D1
rows written and 5 GB D1 a month. One event costs about 7 D1 row writes (issue,
day, hour, install, three counters), one request carries up to 10 events. At
1,000 users with 100 events each a day: about 3M events a month, about 21M row
writes, under the included amounts. The limits above cap abuse well under that:
20,000 events an hour is 14.4M events a month. Do not use Workers Logs for this
(its pricing changed on 2026-12-01).

Spend-limit advice: Cloudflare bills usage past the included amounts, and this
was **not** verified to have a hard account cap. Set usage-based billing
notifications in the dashboard (Billing > Notifications) at the amount the owner
is willing to be surprised by, and keep the global limits above. The spend guard
here follows the app's own fleet cap, not Cloudflare's invoice.

## Deploying (not done)

Config is staged: `wrangler.web.jsonc` and `wrangler.edge-executor.jsonc` hold
`DIAGNOSTICS_DB` (D1 `ytimesy-diagnostics-<stage>`, placeholder ids) and the web
one holds `DIAGNOSTICS_BUCKET` (R2 `ytimesy-diagnostics-<stage>`). The Alchemy
stack (`infra/alchemy/cloudflare.run.ts`) declares both resources, applies
`d1/diagnostics/migrations/` and sets the 30-day rule. The owner runs:

```
node --import tsx scripts/infra.ts plan cloudflare --stage development --build
```

and reads the plan (new D1 database, new R2 bucket with lifecycle rules, two new
bindings on web, one on edge; nothing removed). Then deploy as for any infra
change. Also add `DIAGNOSTICS_TOKEN_SECRET` (a long random string) to the `web`
section of the infra secrets file, and the owner's user id to
`YTIMESY_ADMIN_USER_IDS` if it is not there. Until then the Workers run exactly
as before: with no `DIAGNOSTICS_DB` binding every report is a no-op and the
routes answer 503.

After it is live: turn off `capture_exceptions` in PostHog to avoid double
counting.

## Tested

- Scrubber fuzz (`src/domain/diagnostics-event.test.ts`): chat-like text, home
  and Windows paths, URLs with credentials, API keys and bearer tokens in every
  free-text field; none survive.
- Routes under a local D1 and R2 (miniflare, `src/server/diagnostics/diagnostics-routes.test.ts`):
  allowlist, size caps, token auth and rotation, per-install and global limits,
  spend guard, minidump storage, alerts, owner gate, source map lookup.
- Consent gate and local log (`packages/desktop/src/diagnostics-reporter.test.ts`):
  no network call when sharing is off, the log is still written.
- The page's reports (`src/domain/renderer-report.test.ts`,
  `src/features/app/renderer-diagnostics.test.tsx`): a message, a path on the
  person's disk and a chat id never reach the report or the event; words
  outside the lists are dropped; the blank-chat check tells once per chat after
  three seconds; the boundary shows its card and reports.
- A real Electron against a local stand-in server: a renderer crash produced an
  event and a minidump (87 KB) in the stored tables when sharing was on, and no
  request at all (only the local log) when it was off.
