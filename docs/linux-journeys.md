# Desktop journeys on Linux

The desktop journeys (`packages/desktop/e2e`, `pnpm e2e:desktop`) run on Linux
under xvfb. This note covers what runs where, the CI job, and how a ytimesy
cloud machine would run the same journeys inside its own loop. Design only: the
cloud-machine part is not built.

## What runs where

- A journey whose name carries `@mac` needs a real macOS (Keychain, Dock, native
  menus, signing, launchd). Everything else is a Linux journey.
- `E2E_SET` picks the group (`packages/desktop/e2e/journey-set.ts`):
  `linux` (no `@mac`), `mac` (only `@mac`), `all` (default, the release-time run).
- On a pull request, `.github/workflows/e2e.yml` runs, through
  `e2e-linux.yml` in 2 jobs, the core journeys
  (`packages/desktop/e2e/core-journeys.txt`) and the ones the pull request adds
  or changes (`packages/desktop/e2e/plan-journeys.sh`). That is the gate.
- On a push to main, and on a pull request that changes the harness, these
  workflows or the dependencies, it runs every Linux journey in 8 jobs (main
  skips them when its pull request ran them all on the same files). The
  macOS journeys run on main, nightly and before a release.
- Each runner there has two suites side by side (`at_once: 2` in `e2e.yml`), each
  with its own stack, ports and display. By hand it is one, unless you ask for
  `-f at_once=2`.
- One journey by hand, while fixing it (minutes instead of every shard):
  `gh workflow run e2e-linux.yml --ref <branch> -f files="packages/desktop/e2e/journeys/x.e2e.ts"`.

## Linux specifics in the harness

- Electron runs unpackaged and hidden (`YTIMESY_DEV_HIDE_WINDOW`), drawn into xvfb.
- No keyring on a runner or a VM: the harness sets `YTIMESY_DEV_MOCK_KEYCHAIN=1`
  on Linux, which makes the unpackaged app treat the keyring-less backend as
  system (`keychainKind`'s `devMock`). Never in an installed build.
- The sandbox helper (SUID `chrome-sandbox`) and a GPU are absent:
  `ADEMARK_EXTRA_ARGS="--no-sandbox --disable-gpu --disable-dev-shm-usage"`.
- The page side uses the system Chrome (`E2E_CHROME`, default `/usr/bin/google-chrome`).
- Postgres: a container (or any Postgres) on `127.0.0.1:55432`, user and password
  `rehearsal`, `max_connections=300`, with `REHEARSAL_DB_EXTERNAL=1`.

## In a ytimesy cloud chat (Linux VM)

The chat's agent runs the journeys itself, inside its loop, the way CI does:

1. Image dependencies (once, baked into the VM image): Node 24 and pnpm 10.20,
   git, `xvfb`, Chrome stable, Postgres 17 (apt, no Docker needed: initdb a data
   directory, start on 55432, create the `rehearsal` role), and Electron's
   libraries: libgtk-3-0t64, libnss3, libasound2t64, libgbm1, libxss1, libxtst6,
   libatk-bridge2.0-0t64, libdrm2, libxkbcommon0, libxcomposite1, libxdamage1,
   libxrandr2, libcups2t64, libpango-1.0-0, libcairo2, fonts-liberation.
   Also `workerd`'s runtime needs (glibc, libstdc++), already in the base image.
2. Per repository checkout: `pnpm install`, `YTIMESY_TARGET=cloudflare pnpm build`,
   `(cd packages/desktop && pnpm install && pnpm build)`. Cache `node_modules` and
   the two build outputs on the VM's disk between turns.
3. Run: `xvfb-run --auto-servernum pnpm e2e:desktop <file>` for one journey (the
   agent runs the journey for the change it made, not all of them), with the
   same env as the workflow. All of the VM's journeys share the one stack, so one
   run at a time per VM (ports 8917, 19561 and up).
4. Output the agent reads: the vitest verbose report and `E2E_ARTIFACTS`
   (screenshots and logs of a failed journey) as files in the workspace.

Sizing: the stack (wrangler dev, workerd, Postgres) plus Electron plus Chrome
wants 4 vCPU and 8 GB; a full run is minutes, one journey about a minute after
the stack is ready (startup of the stack is the fixed cost, so run several
journeys per invocation).

Open items: a preinstalled Postgres role and cluster in the image so step 1 is
only a start; a warm stack between runs (today every `pnpm e2e:desktop` starts
and tears down its own).
