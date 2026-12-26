# Verify a change live (the test account)

Agents verify live themselves. **Do not report "not verified".** Sign in as the
synthetic test account, which exists for exactly this.

## In 5 lines

```bash
export YTIMESY_TEST_SESSION_TOKEN=...   # already in your environment (account secret); never paste it
node --import tsx scripts/test-session.ts mint                      # session cookie, 15 min, test user only
node --import tsx scripts/test-session.ts shot --path / --out /tmp/a.png \
  --step "fill:Message=say hi" --step "press:Enter" --step "wait:30000"   # headless Chrome, signed in
node --import tsx scripts/test-session.ts reset                     # delete the test project's data
node --import tsx scripts/test-session.ts seed-usage                # made-up daily token usage for the Usage page's heatmap (cleared by reset)
```

`shot` prints JSON with the page URL, title and visible text; view the PNG with
your read tool. Needs Chrome (`CHROME_PATH`, or the installed `chrome` channel).
Pass `--base http://127.0.0.1:PORT` to use a local server.

## What it is

- One user, `ytimesy-test@example.test` (id `ytimesy-test-account`), with
  `auth_user.is_test_account = true`. A unique index allows exactly one.
- It lives in production, because live verification needs production and a
  second environment would not prove the deployed build. The risk is bounded:
  the account owns only its own rows, the capability reaches no other user, and
  its sessions last 15 minutes.
- Excluded: analytics (no PostHog events), email (the `.test` domain is never
  mailed), public stats and billing (it has no subscription and its id is
  recognised by `isTestAccountId`).
- Mint is `POST /api/internal/test-session` with `Authorization: Bearer <token>`.
  The body has only `action` (`mint`, `reset` or `seed-usage`) and `caller`. There is no
  user id or email parameter anywhere. The server refuses unless the target row
  is flagged, limits mints to 30 an hour, and records each use in
  `test_session_event` and as a `test_session.minted` log line with the caller.
  A wrong or missing token gets 404.

## Model access

A real model turn needs a model connection on the test account. The owner adds
one cheap API key once (below); until then a turn cannot run.

## Threat model and revocation

- The token is derived from the signing root and a version
  (`deriveTestSessionToken`); the Worker keeps only its hash
  (`YTIMESY_TEST_SESSION_TOKEN_SHA256`). Agents get the token as the account
  secret `YTIMESY_TEST_SESSION_TOKEN`.
- A leaked token can mint 15-minute sessions for the test user and reset the
  test user's projects. It cannot reach another user, read the database, or act
  as an admin. The signing root is never exposed.
- Revoke: set `YTIMESY_TEST_SESSION_TOKEN_VERSION` to a new value in the
  production env, deploy, and replace the account secret with the new token.
  Disable entirely by removing the hash secret (the endpoint then answers 404).

## Forbidden

- Listing or querying real users or their data (`auth_user`, projects, chats).
- Minting or forging sessions for real users, or any hand-rolled session.
- Creating GitHub repositories.
- Using production secrets or the database URL to "test".

If the script cannot do what you need, say what is missing; do not work around it.

## End-to-end check after a deploy

The deploy workflows now run the full after-deploy check by themselves and roll
back on a confirmed failure (docs/after-deploy-check.md). `e2e-live.ts` below is
the one-message version for a hand check.

`node --import tsx scripts/e2e-live.ts` signs in as the test account, restores its
project (`seed`), opens a new chat with the Meta+Shift+O shortcut, sends a message and
requires the model's reply (exit 0 only on a reply). Run it after every production
deploy and **before moving any traffic to a new path** (2026-12-02: boxes were pointed at
the AWS origin without one, and Claude turns failed). The composer is labelled
"Task description"; the sidebar's "New chat in <project>" button is hidden behind the
main pane in the headless viewport, so use the shortcut.

## Send now to a turn in the cloud

`node --import tsx scripts/steer-live.ts --shot /tmp/steer.png` asks the test account's model for a long
answer, sends "Stop and say <word>" with Send now while it is written, and prints the seconds from Send to
the word on the page (one short model turn; exit 0 only when the long answer was cut).

## Load check

`node --import tsx scripts/load-live.ts --chats 10 --stagger 1500` opens N chats at once as the
test account (one browser, N pages, one real message each) and prints each chat's reply time, plus
the start and end of the window so Worker CPU and requests for exactly that window can be read from
Cloudflare (GraphQL `workersInvocationsAdaptive`). Real turns: a little model spend and one
Freestyle VM per chat. Keep N small. Measured 2026-12-02 (Opus 5.5 API key, boxes via the Worker):
1 chat 37-40 s to a one-word reply (VM prepare `granted` 9-151 s, median ~30 s, in the
`box-vm-ensure` log line); 10 chats at once: 5 replied in 37-100 s, 5 had not in 240 s; web Worker
about 6 CPU-s and 100 requests per open tab per 5 minutes.

### Measured 2026-12-02, after fixing setup dispatch (#139) and with a project template

- One fresh chat, one-word reply: 17-25 s with a template, 37-53 s without one (a project whose setup never ran).
- Ten chats at once (one user, one project): all turns completed on the server (average 9 s each); pages saw the reply in 17-33 s. Pages that lost the race for the shared empty draft chat never showed theirs: a harness limit, not an app failure.
- Web Worker per 10 open tabs per 5 minutes: about 1,110 requests and 61 CPU-seconds (about 74 CPU-s and 1,330 requests per tab-hour). Edge Worker: about 100 requests and 7 CPU-seconds.
- Workers Paid includes about 1,000 CPU-s and 333,000 requests per day. 100 users at one tab-hour a day use about 7,400 CPU-s (7x over); at four hours, 29x over; overage is about $19 a month at four hours.
- Known gaps: GPT models, the Claude subscription path and 100 distinct users were not measured (the test account has one API-key model).

## Load users (many users, not one user many times)

A load test from the one test account shares that user's limits (its chat object, usage meter,
GitHub installation, model plan) and so understates what many users would see. `ytimesy-load-001`
to `-900` are flagged test accounts for this, made by two more capability-token actions on
`/api/internal/test-session`:

- `seed-load-users` `{ count, apiKey, baseUrl? }`: each gets its own project for the seed repository (ids
  copied from the test account's, no GitHub call), a ready workspace and an Anthropic API-key model
  connection made through the normal path with the given key (sealed there, never logged). Repeating
  it changes nothing that exists. With `baseUrl` (https, public host, no credentials, query, fragment
  or port; ends in `/v1`) the connection points there instead of Anthropic, see "Fake model" below.
  A bad `baseUrl` answers 400 `invalid-base-url` before anything is created.
- `mint-load-sessions` `{ count, from? }` (with `from`, users `from+1` to `from+count`; without it, users 1 to `count`): a 15-minute session per load user, one call, not counted in the
  30-per-hour limit. Only users that were seeded and flagged.

`node --import tsx scripts/load-live.ts --users --chats 50 --model "Anthropic:Claude Haiku 5.5"` runs
one chat per load user. For their workspaces to start on EC2, the EC2 lists must name the family:
`YTIMESY_EC2_WORKSPACE_USERS` and `YTIMESY_EC2_PREFER_USERS` accept a prefix entry `ytimesy-load-*`
(a bare `*` still never prefers). Remove that entry after the test.


### Fake model (load tests with no model spend)

A standalone Worker in `infra/fake-model/` answers the Anthropic Messages API, so load users run real
turns (queue, box, chat object, streaming, usage writes) without a token of cost. It must be a public
HTTPS endpoint, because the model endpoint guard (`model-endpoint.ts`) only connects to public
addresses; the guard is not changed.

Deploy it (nothing here touches the app or production):

```sh
npx wrangler deploy --config infra/fake-model/wrangler.jsonc
openssl rand -hex 24   # the key; keep it, it is shown once
npx wrangler secret put FAKE_MODEL_KEY --config infra/fake-model/wrangler.jsonc   # paste the key
curl https://ytimesy-fake-model.<account>.workers.dev/health
```

Until the secret is set every call but `/health` answers 401. `FAKE_TTFT_MS` (default 600) and
`FAKE_TOKENS_PER_SEC` (default 60) are plain vars in `wrangler.jsonc`; a direct call can override them with
`?ttft=` and `?tps=` (capped at 10 s and 2,000 tokens/s), but a connection URL cannot carry a query, so
the app uses the vars.

Seed load users against it, the key being the same `FAKE_MODEL_KEY` and the base URL ending in `/v1`:

```sh
curl -s https://ytimesy.com/api/internal/test-session \
  -H "Authorization: Bearer $YTIMESY_TEST_SESSION_TOKEN" -H "Content-Type: application/json" \
  -d "{\"action\":\"seed-load-users\",\"caller\":\"load\",\"count\":150,\"apiKey\":\"$FAKE_MODEL_KEY\",\"baseUrl\":\"https://ytimesy-fake-model.<account>.workers.dev/v1\"}"
```

New users get a connection at the fake. A load user already connected (to Anthropic, or to another fake
URL) is re-pointed in place with the new key (same connection id, so its chats keep their model);
one already at that URL is left alone. The response counts re-pointed users in `modelsConnected`.
Without `baseUrl` the action behaves as before and leaves existing connections as they are, so to go
back to the real API, delete the load users' connections first or connect them with the real key.
The connection keeps the Anthropic provider, so the picker offers the same Claude models; because the
host is not api.anthropic.com the app skips the adaptive-thinking and thinking-binding options and the
model-metadata read, as it does for any non-official host.

It does not emulate: tool calls (it only ever answers text, so a turn that needs the bash tool never
runs one; the load prompt "Reply with exactly the word X" needs none), thinking blocks, real latency
variance or rate limits (fixed time to first token, then a steady rate), long outputs (a reply is the
asked word or one short sentence), prompt caching, context limits or token counts beyond a rough
characters-over-four estimate, and compaction.
