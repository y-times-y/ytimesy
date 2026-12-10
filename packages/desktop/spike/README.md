# Local-first spike prototypes (throwaway)

Findings: `docs/design/local-first-spike.md`. Nothing here is product code. Run from the repo root of a
checkout with `pnpm install --frozen-lockfile` done in the root and in `packages/desktop`.

Ports used: 18787/18788 (device hub), 18789/18790 (sealed box), 18791 to 18793 (offline test servers).
Never the dev app's 9333/3000/3100.

Shorthand (macOS; on other OSes use the electron binary under `node_modules/electron/dist`):

```bash
cd packages/desktop
ELECTRON_NODE="ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
```

## Packaged spike app (Q1, Q2 keychain, Q6, Q7)

```bash
cd packages/desktop
# fixtures for the asar test (generated here, not committed)
ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/Electron.app/Contents/MacOS/Electron -e \
  'const {DatabaseSync}=require("node:sqlite");for(const n of ["fixture.db","fixture-unpacked.db"]){const d=new DatabaseSync("spike/app/"+n);d.exec("create table if not exists t(a); insert into t values(1),(2),(3)");d.close()}'
# build (asar on, unsigned; output spike/out, ignored by git)
CSC_IDENTITY_AUTO_DISCOVERY=false node node_modules/electron-builder/cli.js --dir --projectDir spike/app
B=spike/out/mac-arm64/ytimesy-spike.app/Contents/MacOS/ytimesy-spike
D=$(mktemp -d)
SPIKE_MODE=q1      SPIKE_DIR=$D $B && cat $D/q1.json        # node:sqlite in main/worker/utility, WAL, concurrency, asar, exclusive lock
SPIKE_MODE=q6      SPIKE_DIR=$D $B && cat $D/q6.json        # IPC latency, 2,000-item thread, streaming latency
SPIKE_MODE=offline SPIKE_DIR=$D $B && cat $D/offline.json   # offline: no-store, cacheable, service-worker shell
for i in $(seq 15); do d=$(mktemp -d); SPIKE_MODE=cold SPIKE_SQLITE=1 SPIKE_DIR=$d $B; cat $d/cold.json | grep -E 'uptimeAt|sqliteInit'; done   # cold start cost (SPIKE_SQLITE=0 for the baseline)
bash spike/bench/keychain.sh "$PWD/$B" $(mktemp -d)         # real login keychain: create, reopen, key lost + recovery
# the keychain script creates a "ytimesy-spike Safe Storage" item; remove it afterwards:
#   security delete-generic-password -s "ytimesy-spike Safe Storage"
```

## Node-side benchmarks (Electron 45 as node: same BoringSSL and node:sqlite as the app)

```bash
cd packages/desktop
ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --expose-gc spike/bench/crypto.cjs   # Q2 throughput, 2,000-item open, search
ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/Electron.app/Contents/MacOS/Electron spike/bench/crash.cjs                 # Q3 kill -9 matrix, random kills, WAL truncation, fsync settings (exit code 1 on any failure)
# SQLCipher comparison: install OUTSIDE the repo
mkdir -p /tmp/sqlcipher && (cd /tmp/sqlcipher && npm init -y && npm install better-sqlite3-multiple-ciphers --ignore-scripts)
NODE_PATH=/tmp/sqlcipher/node_modules ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/Electron.app/Contents/MacOS/Electron spike/bench/sqlcipher.cjs
```

## Cloudflare prototypes (local only)

```bash
# from the repo root; each script copies its worker to a temp dir and starts `wrangler dev --local`
node scripts/spike-device-hub/test/run.mjs                          # all hub scenarios (hibernation takes about 70 s)
node scripts/spike-device-hub/test/run.mjs --only=relay,sizes,backpressure,reconnect,cutMidStream,many,hibernation
node scripts/spike-device-hub/sealed/test.mjs                       # sealed-box interop and RFC vectors (exit 1 on failure)
node scripts/spike-device-hub/cost-model.mjs                        # Durable Objects / Workers cost table
```

The temp-dir copy exists because wrangler refuses to start when an ancestor directory holds a stray
`.wrangler/deploy/config.json` (one exists above this checkout).
