# Local-first chats: phase 0 spike findings

Status: spike, 2026-12-02. Base: `desktop-try`. Everything here is measured by throwaway
prototypes in `packages/desktop/spike/` and `scripts/spike-device-hub/` (exact commands in
`packages/desktop/spike/README.md`). No product code changed; nothing pushed, deployed or
migrated; no real database or Cloudflare account used (Workers ran under
`wrangler dev --local`). Reads with [local-first-chats.md](local-first-chats.md).

Machine: macOS 26.x (Darwin 25.5), Apple silicon, APFS SSD. Runtime: Electron 45.4.1
(Chromium 156, **Node 24.22.3**, **SQLite 3.54.1**, ABI modules 150). Windows and Linux
were not run (see "What I could not run").

## Verdict table

| # | Question | Verdict | One line |
|---|---|---|---|
| 1 | `node:sqlite` in the packaged Electron | **GO** | Built in; loads in main, worker_thread and utilityProcess; WAL and 3-process concurrency clean; +2.1 ms cold start; no ASAR unpack needed for the library (the DB file just must live outside the asar) |
| 2 | Encryption at rest on by default | **GO with change** | Field-level AES-256-GCM on `node:sqlite` costs 5 to 25 percent on writes and about 2x on a full 2,000-item read (24 ms); Keychain is read once per launch with no prompt for the creating signed app; recovery key tested. Change: search must be an in-memory index (no SQL search over ciphertext); and `safeStorage` sync APIs are deprecated in Electron 45 |
| 3 | Crash durability | **GO with change** | 30 boundary kills + 160 random kills + 4 WAL truncations: zero acked loss, zero corruption, turn state recovered locally. Change: on macOS `synchronous=FULL` is NOT power-loss durable without `fullfsync=1` (4.4 ms per commit); use it only at checkpoint and finalize |
| 4 | DeviceHub standing connection | **GO with changes** | Hibernation, wake, ping without waking, reconnect and relay all work; real cost at 1,000 and 10,000 computers is inside or near the Workers Paid allowances when idle, and is dominated by reader-seconds. Changes: explicit end frame, credit window, 32 MiB cap, liveness watchdog, do not rely on server-initiated close |
| 5 | Sealed transit queue | **GO** | X25519 + HKDF-SHA256 + AES-256-GCM interoperates byte for byte between workerd WebCrypto and node:crypto (RFC 7748 and RFC 5869 vectors pass); 61 bytes overhead |
| 6 | Bridge latency for local reads | **GO** | 100 items (350 KB) 1.1 to 1.3 ms round trip through IPC incl. decrypt; 2,000 items (12 MB) 31 to 43 ms; progress events reach the renderer in a median 1 ms |
| 7 | Offline shell | **Leave out of v1 (confirmed)** | Today a dropped network shows `offline.html`, never content. A service-worker shell works in the packaged Electron (proven), but the real app is SSR with server functions, so offline reading needs the page to render from local data: that is phase 2 work, not a cache toggle |

## 1. `node:sqlite` in the packaged Electron

Method: `electron-builder --dir` of a spike app (asar on, Electron 45.4.1; `packages/desktop/spike/app`),
run as the packaged binary. The product's own `pnpm dist:dir` also builds (unsigned with
`CSC_IDENTITY_AUTO_DISCOVERY=false`; with a Developer ID in the keychain the build stalls on the signing-key prompt).

Results (packaged, `app.isPackaged=true`):

- Embedded: Node 24.22.3, SQLite 3.54.1. `require("node:sqlite")` 0.9 ms; open + WAL + schema 2.2 ms. No experimental warning printed. FTS5 is compiled in.
- Loads and works in the **main process**, a **worker_thread** (the runner's shape, `main.ts` `new Worker`) and an Electron **utilityProcess**.
- Concurrency over 3 s: main writer + a utilityProcess writer + a worker_thread reader + a utilityProcess reader on one WAL file: 8,898 + 76,408 writes and 72,623 reads, **0 SQLITE_BUSY** (`busy_timeout=5000`), final `integrity_check` ok, 85,307 rows.
- Single-writer guard for free: `locking_mode=EXCLUSIVE` makes a second opener fail with "database is locked" and creates no `-shm` file.
- ASAR: opening a DB path inside `app.asar` fails ("unable to open database file") because SQLite uses real file I/O; an `asarUnpack`ed file opens at `app.asar.unpacked/...`. The library itself is built in, so the only rule is: the DB lives in `userData`, never in the bundle.
- Cold start (15 launches each, packaged, no window): process ready at 42.0 ms either way; opening the store adds **2.1 ms median** (1.96 to 2.48).
- File locking and non-local folders: not testable here (no network share). What I did verify: the DB must not be copied while open (a copy of `chats.db` without its `-wal` loses recent commits; use `VACUUM INTO` or the backup API, as the design says) and `EXCLUSIVE` locking works without shared memory. Guidance from SQLite's own docs (not measured): WAL needs a local filesystem with working mmap and locks; on SMB/NFS/iCloud/Dropbox folders do not place the store there. `userData` is under `~/Library/Application Support` (not synced by default), so the real exposure is a user who moves their home folder; detect the filesystem type at open and refuse WAL on `nfs`, `smbfs`, `afpfs`, `webdav`.
- Alternative not needed. For completeness: `better-sqlite3-multiple-ciphers` 13.2.0 ships **N-API prebuilds for 8 platform/arch pairs (2.3 to 3.3 MB each)** and loaded in Electron 45 without any rebuild; sqlite-wasm was not tried.

Verdict: **GO**. `node:sqlite` wins: zero native modules, no rebuild, no signing surface, works in all three process kinds.

## 2. Encryption at rest

Prototype (`spike/app/lib/store.cjs`, `keys.cjs`): AES-256-GCM per record (`0x01 | nonce(12) | ct | tag(16)`),
AAD = `chat_id:position` (a ciphertext cannot be moved to another row), one random 32-byte data key.
Key wrapped by Electron `safeStorage` (stored beside the DB, outside it) and by a recovery key
(32 random bytes, shown once as `YTY1-` plus 13 groups of base32 with a 2-byte checksum; the data key wrapped under it is stored in the DB meta). Run in Electron 45 (BoringSSL).

Throughput (single item per transaction, `synchronous=NORMAL`; batched = one transaction; medians):

| Item size | Plain write | Encrypted write | Plain read 1 | Encrypted read 1 | Batched enc MB/s |
|---|---|---|---|---|---|
| 1 KB | 0.031 ms | 0.035 ms | 0.014 ms | 0.018 ms | 27.6 |
| 10 KB | 0.051 ms | 0.057 ms | 0.029 ms | 0.035 ms | 64.6 |
| 50 KB | 0.130 ms | 0.174 ms | 0.092 ms | 0.136 ms | 80.3 |
| 200 KB | 0.607 ms | 0.670 ms | 0.300 ms | 0.387 ms | 69.6 |

Raw AES-GCM in this runtime: 1,748 MB/s encrypt, 2,465 MB/s decrypt. Encryption is not the bottleneck; SQLite and JSON are.

A 2,000-item thread (11.5 MB plaintext, realistic mix: 70 percent about 1 KB, 25 percent about 5 KB, 4 percent about 50 KB, 1 percent about 200 KB): open all 2,000 and parse: **12.0 ms plain, 23.7 ms encrypted** (p95 27.4); latest page of 100: 0.35 vs 0.74 ms; heap +88 MB plain vs +108 MB encrypted (rss +85 vs +52; the heap number is the parsed objects, same order either way). DB size 15.3 vs 15.4 MB (28 bytes overhead per row).

Search over encrypted content (30,000 items, 169 MB plaintext, 300 chats; synthetic text with a small vocabulary, so index sizes are indicative only):

| Approach | Build | Query | Memory / disk | Behaviour |
|---|---|---|---|---|
| In-memory decrypted inverted index | 3.6 s, once per launch (background) | 0.0001 ms | +75 MB heap | whole-word and prefix by scanning the token map; rebuilt each launch or persisted as an encrypted blob |
| Decrypt and scan per query | none | 427 ms | none | substring works; acceptable for a "search this chat" box, not for all chats |
| Blind HMAC token index in the file | 15.9 s vs 2.2 s write (7x slower writes), 332 vs 231 MB file | 0.018 ms | +100 MB disk | exact whole word only, no prefix or phrase or ranking; leaks token frequency and co-occurrence to anyone with the file. **Rejected** |
| Plaintext FTS5 (baseline, what SQLCipher keeps) | 1.7 s | 0.059 ms | 217 MB | everything FTS5 does |

Whole-file SQLCipher via `better-sqlite3-multiple-ciphers` (2,000-item thread, same machine):

| Mode | open | single commit | 2,000 batch | open 2,000 | latest 100 |
|---|---|---|---|---|---|
| plain (this lib) | 9.4 ms | 0.029 ms | 88 ms | 7.8 ms | 0.17 ms |
| sqlcipher, raw key | 2.0 ms | 0.074 ms | 253 ms | 53.9 ms | 0.07 ms |
| sqlcipher, passphrase (PBKDF2) | **140.8 ms** | 0.071 ms | 240 ms | 51.7 ms | 0.08 ms |
| chacha20-poly1305, raw key | 1.1 ms | 0.042 ms | 151 ms | 25.9 ms | 0.11 ms |

FTS5 over a SQLCipher file: 30,000 items built in 5.0 s, query 0.057 ms. File header is opaque (not "SQLite format 3"), and schema, ids, timestamps and sizes are hidden (field-level leaves them readable).

Keychain (macOS, packaged spike app, real login keychain, unique service name, item deleted afterwards):

- First `safeStorage` use created the "<app> Safe Storage" item and wrapped the key in 0.9 ms; next launch unwrapped in 0.6 ms; both with **no prompt** (the process was watchdog-killed if it blocked; it never did). 200 further encrypt/decrypt pairs: 1.6 microseconds median. So one read per launch, held in memory, costs nothing.
- Prompts: the creating app's code signature is on the item's ACL, so the same signed binary never prompts. The spike build is ad-hoc signed and its designated requirement is `cdhash H"..."`, which changes with every build, so **an ad-hoc or unsigned build prompts after each update; a Developer ID signed build has a team-id based requirement that stays stable across updates** (documented macOS behaviour; I did not provoke a prompt on the user's machine to confirm). The existing app already holds a "ytimesy Safe Storage" item for model keys (`host.ts` `keychainCipher`), so the data key adds **no extra prompt** beyond what exists today.
- Dev runner (`YTIMESY_DEV_MOCK_KEYCHAIN=1`, Chromium `--use-mock-keychain`): works, but its fixed secret means data written under the mock cannot be read under the real keychain and vice versa; a dev store must be a separate store.
- Key lost or reset: simulated by opening the real-keychain-wrapped blob under a different keychain secret: `safeStorage.decryptString` throws "Error while decrypting the ciphertext", the store reports key-unavailable, the recovery key unwraps the data key (0.2 ms), the key is re-wrapped under the new keychain secret, and all 50 test rows read back. A wrong recovery key and a one-character typo are both rejected by the checksum. Opening with a random key fails on the GCM tag, never returns garbage. With neither the keychain nor the recovery key, the history is gone: that is the cost of encrypt-by-default and the first-run recovery-key step must be unskippable.
- **Electron 45 prints deprecation warnings for `safeStorage.encryptString`, `decryptString` and `isEncryptionAvailable` (use the `...Async` forms). `host.ts` uses the sync forms.** The store's wrap/unwrap must take the async API, and `host.ts` needs the same change before the sync forms are removed.
- Linux without a keyring gives `basic_text` (obfuscation only, per the existing `systemKeychain()` check); Windows DPAPI protects against other users, not malware as the user. Not run.

Recommendation: **field-level AES-256-GCM on `node:sqlite`** for v1, because search is not in v1 (design 3.7), it keeps zero native modules, and recovery and rotation are simple. Keep the store behind a narrow interface so whole-file encryption is a swap: choose SQLCipher (raw key, never a passphrase: 141 ms KDF; prefer the library's ChaCha20 mode if the cipher choice is free, 25.9 vs 53.9 ms) the day local full-text search over all chats is required, or if hiding metadata (ids, timestamps, sizes) matters. Packaging cost of that swap: one N-API `.node` per platform (2.3 to 3.3 MB; universal macOS carries both darwin binaries, distinct file names), asarUnpack of the `.node`, an extra signed Mach-O/DLL on the update path; license MIT. I did not package it into the app or test it on Windows or Linux.

## 3. Crash durability

Prototype: `spike/bench/crash.cjs`. A scripted turn of 34 transactions: begin-turn (turn row + user item), 30 progress items, tool-start, tool-finish (journal + result item), checkpoint (12 message rows + item, `synchronous=FULL`), finalize (item + turn completed + chat idle, FULL). Encrypted store, WAL.

- **Every boundary**: for ops begin-turn, progress-0, progress-1, progress-29, tool-start, tool-finish, checkpoint, finalize (and the surrounding ones), `SIGKILL` sent by the writer itself *before BEGIN*, *inside the transaction before COMMIT*, and *after COMMIT before the ack*: 30 kills. Every run: `integrity_check` ok, item positions contiguous, all GCM tags valid, no acked item lost, at most the one in-flight op present beyond the last ack (the after-commit case), checkpoint either 0 or all 12 message rows (atomic). Failures: **0**.
- **Random kill -9** at 150 to 450 ms into a continuous writer, 160 trials: acked items lost 0, integrity failures 0, torn records 0, at most 1 committed-but-unacked item.
- **Torn WAL tail** (copy of a killed DB's 284 KB WAL truncated to 25, 50, 75, 99 percent): integrity ok every time; the store keeps exactly the committed prefix (0, 10, 20, 30 items), contiguous, all decrypt.
- **Recovery without a server**: a `turn` row left `running` is orphaned by its `owner_epoch`; the restart routine marks it `resumable`, bumps `run_attempts`, and turns every tool-journal entry still `started` into an "interrupted" result item (never replayed). Verified for the kill after `tool-start` (journal entry interrupted) and at every other point (resumable). A finalize that committed is left `completed`.
- **fsync settings** (single-item commits, APFS SSD, encrypted):

| Setting | 1 KB: commits/s, median, p99 | 50 KB: commits/s, median, p99 |
|---|---|---|
| OFF | 24,816, 0.033 ms, 0.093 | 3,876, 0.186 ms, 4.2 |
| NORMAL | 22,826, 0.032 ms, 0.074 | 3,918, 0.184 ms, 5.0 |
| FULL | 13,924, 0.060 ms, 0.125 | 3,644, 0.215 ms, 4.3 |
| FULL + `fullfsync` (F_FULLFSYNC) | **218, 4.4 ms, 8.3** | **183, 5.1 ms, 16.9** |
| NORMAL + `fullfsync` | 8,424, 0.050 ms, 0.154 | 2,133, 0.213 ms, 14.8 |

What this means: `kill -9` of the app cannot lose a committed transaction in any setting (the data is in the OS page cache). Power loss or an OS crash is the case the setting decides, and I **could not simulate it**. On macOS plain `FULL` calls `fsync`, which does not flush the drive cache, so it is as fast as NORMAL and not truly power-safe; only `fullfsync=1` is, at about 4.4 ms per commit. WAL with `NORMAL` loses at most the last few commits on power loss and never corrupts. Recommendation: `NORMAL` for progress items; `FULL` plus `fullfsync=1` (set per-statement with `pragma synchronous=FULL` around the transaction) for checkpoint, finalize and message receipt, which is a handful per turn (about 4.4 ms each, p99 8 ms); keep `checkpoint_fullfsync=1`. This refines the design's "synchronous=FULL for the writes that end a step".

## 4. DeviceHub standing connection

Prototype: `scripts/spike-device-hub/` (a `DeviceHub` Durable Object using the hibernation API, `wrangler dev --local`, wrangler 4.149.0). The computer holds one outbound WebSocket (bearer device token). A web request is signed by the edge Worker (HMAC envelope with expiry here; the product would use the existing `ytdi1` key family) and relayed over the socket; the computer verifies the signature and expiry and streams frames back; the DO writes them into a `TransformStream` returned as the viewer's response. Local results:

- Relay: first request 35 ms, small request median 2.2 ms (p95 3.5), 12.8 MB streamed in 91 ms (137 MB/s), device offline answered 503 in 4 ms.
- **Hibernation**: after 30 s idle the DO instance was replaced (new constructor generation) while the device socket stayed connected (`sockets=1`, no close event), and the next relay worked. Local emulation hibernated, so the wake path is exercised, but the **billing effect of hibernation is documented, not measured here** (no Cloudflare account used).
- **Ping without waking**: `setWebSocketAutoResponse("ping","pong")`: 6 of 6 pings answered, **0 handler invocations**; `getWebSocketAutoResponseTimestamp(ws)` returns the last ping age (2.0 s), so the hub can treat a socket with no ping for 2 intervals as half-open without running code per ping.
- **Message size**: 1, 4, 16 and 31 MiB messages relay intact (32,505,856 bytes at 31 MiB). A 33 MiB message closes the device socket with **1009**; the viewer sees a 200 with 0 bytes and no error. Documented limit: 32 MiB received (Durable Objects limits page, changelog 2025-10-31). Use 256 KB frames (as the design says); the cap is a protocol guard, not a design point.
- **Truncation is silent**: when the device vanished mid-stream (50 chunks, died after 10), the viewer's `fetch` body ended after 640 KB with **no error**. The stream needs an explicit terminal frame (for example a last NDJSON line `{"t":"end"}`) and the client must treat a stream without it as failed. With the fix that aborts pending streams on `webSocketClose` the viewer saw the cut in 34 ms (without it, the 60 s idle timeout).
- **Backpressure** (viewer reads one 256 KB chunk per 150 ms of an 80-chunk, 20 MB stream, quits after 20): with a 4-frame credit window the hub queued at most **4 chunks / 1 MB** and the device stopped sending; without a window the device sent all 80 and the hub queued **69 chunks / 17.3 MB** before the viewer left. Memory per request is bounded only with credits. (The credit is returned after the viewer-side write resolves, which is the backpressure point.)
- **Reconnect**: hub-initiated close 158 ms to reconnected, abrupt client loss (no close frame) 110 to 120 ms (hub saw the close and held 1 socket), a second connection for the same device replaced the first (old closed 4000, hub 1 socket), 200 devices connected in 344 ms with 40 concurrent reads all correct, worker process restart: device reconnected 52 ms after the Worker came back with jittered backoff 0.1 to 2 s.
- **Findings that change the design**: (a) in `wrangler dev --local` a server-initiated close handshake completed on the wire but the TCP socket was never torn down (client stayed CLOSING indefinitely); a real device client must finish the close itself and must own a liveness watchdog rather than depend on close events. Not verified on production. (b) In `webSocketClose` do not echo reserved codes: `ws.close(1006)` throws, and in my first version that skipped the cleanup of in-flight requests; Cloudflare's own example filters 1004, 1005, 1006, 1015. (c) Close codes the DO may send are 1000 or 3000 to 4999 (1012 is invalid).

Cost model (docs fetched 2026-12-02; `scripts/spike-device-hub/cost-model.mjs` computes the table). Prices: Durable Objects Paid: 1M requests included then $0.15 per M, 400,000 GB-s included then $12.50 per M GB-s (128 MB billed regardless of use), incoming WebSocket messages billed 20:1, **no charge for outgoing messages, protocol pings or auto-response**, an idle hibernation-eligible object accrues no duration, a WebSocket accepted without the hibernation API bills duration the whole time it is connected. Workers Paid: 10M requests then $0.30 per M, 30M CPU-ms then $0.02 per M. (Hyperdrive and Postgres cost are not priced here; DB queries per second are shown instead.) Assumptions: a computer reconnects 10 times a day, sends a 5-minute presence message, readers stream 2 frames per second while active, 1.5 ms CPU per HTTP poll.

| Scenario (all month, computers always on) | Requests | DB load | Monthly cost |
|---|---|---|---|
| 1,000, **today**: 20 s register + 3 s claim | 994M Worker | about 383 qps constant | about $324 |
| 1,000, **first-word long poll**: 20 s held wait + 20 s register | 259M Worker | about 1,050 qps (queue re-check each second per wait) | about $82 |
| 1,000, **held hub socket**, no readers | 0.73M DO requests, 0.01M GB-s | 3.3 writes/s | **$0** (inside included) |
| 1,000 held, readers 10 min/day each | 2.8M DO, 2.3M GB-s | 3.3 writes/s | about $24 |
| 1,000 held, readers 60 min/day each | 13.3M DO, 13.5M GB-s | 3.3 writes/s | about $166 |
| 10,000, today | 9,936M Worker | about 3,833 qps | about $3,275 |
| 10,000, first-word long poll | 2,592M Worker | about 10,500 qps | about $852 |
| 10,000 held, no readers | 7.3M DO, 0.11M GB-s | 33 writes/s | about $1 |
| 10,000 held, readers 10 min/day | 28.3M DO, 22.6M GB-s | 33 writes/s | about $282 |
| 10,000 held, readers 60 min/day | 133M DO, 135M GB-s | 33 writes/s | about $1,707 |

Reading it: idle connection is effectively free and sits inside the Workers Paid included allowances at 1,000 computers (0.73M of 1M DO requests) and costs about $1 at 10,000. What hibernation really saves is duration: idle time is free and only reader-seconds cost, about $0.0016 per reader-hour (3,600 s x 0.125 GB x $12.50/M). The per-reader cost is flat because an active stream pins the object. The poll designs cost the most and, more important than dollars, hit Postgres at hundreds to thousands of queries per second for 1,000 idle computers. The first-word long poll halves the Worker bill but triples the DB load because each held wait re-checks the queue every second; the hub needs none of that because the server pushes when it enqueues. Also note the existing `docs/cloudflare-budget.md` meters and degrades on DO GB-seconds and requests: a hub changes the meter's inputs and its limits need review. Caveat: the 20 s heartbeat and 3 s claim are only counted while the runner is on; laptops are on perhaps a third of the month, which scales the first two rows down proportionally.

## 5. Sealed transit queue

Prototype: `scripts/spike-device-hub/sealed/` (Worker in workerd with WebCrypto; computer side `node.cjs` with `node:crypto`).

Format: `0x01 | epk(32) | nonce(12) | AES-256-GCM(ciphertext | tag 16)`, key = HKDF-SHA256(ikm = X25519(eph, recipient public), salt = epk || recipient public, info = "ytimesy-sealed-v1"), AAD = `0x01 | epk | context` where context binds device, chat and message ids (a row copied to another message fails). Results (all pass): workerd X25519 matches the RFC 7748 section 6.1 vector; workerd HKDF matches RFC 5869 A.1; node X25519 matches RFC 7748; **Worker seals / Node opens**; **Node seals / Worker opens**; with the same ephemeral key and nonce the two implementations produce **byte-identical output** (vector in the test output: recipient public `9d9uo0AmkvHE5IHZfkkB0wUyHISdvJlOdCQEeejYwDE`, ephemeral private `cB28iatktj8p120gz6gicruTjracy4nayybsOiaD-EQ`, nonce `09` x12, plaintext "vector", context "ctx", sealed hex `01dfa926...430c`); a wrong context, a flipped ciphertext bit and another device's key are all refused.

Size: 61 bytes fixed overhead (123 B plaintext became 184 B, 248 B in base64). Messages ride in a `bytea` row or a DO message (32 MiB cap); attachments should be encrypted client-side with a random content key placed inside the sealed payload and stored as opaque objects, so the object store never holds plaintext (the design's "sealed" claim then covers attachments too). Speed: Node seal of 1 MiB 0.75 to 1.7 ms, open 0.5 ms.

What the server can see: ciphertext length (so message size within a byte-ish), device id, chat id (needed for routing), message id, enqueue and ack times, sender session and IP, and, in memory during sealing, the plaintext (the Worker holds the plaintext to seal it: **not end-to-end**; browser-side sealing is the v2 item the design already lists). What it cannot see at rest: text, attachment contents or names (if names are inside the payload), model choice if inside the payload. The recipient public key must be fetched from the server, so a compromised server could substitute its own key (the usual key-substitution caveat; pin the key in the app and show a fingerprint in settings if this matters).

## 6. Bridge and data-path latency

Method: packaged spike app, a hidden window with a sandboxed preload exposing `ytimesyDesktop.chats.page`, store = 2,000 items (11.5 MB plaintext, 15.4 MB DB), encrypted, store owned either by main or by a `worker_thread` (the runner's shape: renderer to main to worker and back). Medians; the renderer timer resolution is 0.1 ms.

| Request | Route | Payload | Round trip | Main-side | Worker-side (decrypt+query) |
|---|---|---|---|---|---|
| 100 items, parsed in main | main | 358 KB | 1.3 ms (p95 2.6) | 0.87 ms | - |
| 100 items, as JSON strings | main | 358 KB | 1.2 ms (p95 3.2) | 0.80 ms | - |
| 100 items, parsed | worker | 358 KB | 1.2 ms (p95 1.8) | 0.88 ms | 0.73 ms |
| 100 items, strings | worker | 358 KB | 1.1 ms (p95 2.3) | 0.84 ms | 0.73 ms |
| 2,000 items, parsed | main | 12.1 MB | 36.7 ms (p95 49) | 28.5 ms | - |
| 2,000 items, strings (+2.6 ms JSON.parse in renderer) | main | 12.1 MB | 30.8 ms | 22.9 ms | - |
| 2,000 items, parsed | worker | 12.1 MB | 43.0 ms (p95 68) | 34.2 ms | 27.3 ms |
| 2,000 items, strings | worker | 12.1 MB | 35.5 ms | 29.2 ms | 22.5 ms |

So a page of 100 is about 1 ms, the hop through the worker adds nothing measurable at this size, and the whole 2,000-item thread opens in about 31 to 43 ms. Structured clone is not the cost; decrypt plus read is (about 18 ms of the 30 for 12 MB). Sending JSON strings and parsing in the renderer is marginally cheaper than cloning objects. The design's page size (4 turns, 256 KB) is far inside this.

Streaming: the worker appends an encrypted item and commits, tells main, main `webContents.send`s it: **median 1 ms, p95 3 ms** (40 events at 20 per second, 1 KB items), including the encrypted write and commit. The first-word branch's `local.onTurnProgress` relay (verified present on `first-word`: `preload.ts`, `desktop-bridge.ts`, `workspace-home.tsx`) can feed the same store view without double work if the event carries the item itself and its `position` and `rev`: the renderer applies it directly and uses `chats.since(rev)` only to backfill after a gap or a window reload; reading the item back from the store after each event would add a decrypt per event for no gain. Order matters: commit to the store, then emit, so a reload never sees an event for a row that is not durable.

## 7. Offline behaviour and a cached app shell

Today (`main.ts`): the window `loadURL`s the remote origin; on `did-fail-load` it shows the bundled `offline.html` and retries on the web app's schedule. Measured in the packaged spike app against a local server that I stopped (three fresh origins):

| Setup | Offline reload of the same URL | Offline other route |
|---|---|---|
| A. Today's shape: SSR page `no-store`, hashed assets immutable | fails, ERR_CONNECTION_REFUSED (-102) | fails |
| B. HTML cacheable (`max-age=3600`), assets immutable | **loads from HTTP cache** (5 ms) | fails |
| C. Service worker precaching `/` and the hashed asset, navigation falls back to the cached shell | **loads** (5 ms) | **loads** (SPA-style fallback) |

So: today there is no offline content, only the offline page. Cached assets alone do not help because the document itself is no-store SSR (`public/_headers` only marks `/assets/*` immutable). A service worker shell is feasible in Electron 45 (registered and controlling on a localhost origin; the real origin is https). The production client build here is 706 asset files, 23 MB on disk, 19.9 MB JS raw / 4.2 MB gzip across all route chunks (measured from a local `vite build`; its server half failed at the `cloudflare:sockets` import in this environment, which is unrelated to the spike); a shell would precache the entry and the chat route chunks, a fraction of that.

Cost of leaving it out versus including it: leaving it out means the desktop window with no network shows the offline page even though the local chats are on disk, so "local chats keep working" is true for running turns and false for reading. Including a shell is not just a cache: the page is server rendered and its data comes from server functions, so offline reading requires (1) a SPA-renderable shell for the chat route, (2) the page's data layer reading device chats from the bridge (phase 2 work anyway), (3) a versioned cache strategy tied to the desktop update model and to web deploys (a stale shell calling new server functions), and (4) auth/session handling when the session cookie cannot be validated. Recommendation unchanged: not in v1; design phase 2's bridge-backed data layer so a shell is a later addition, and record that the first honest offline feature is "open a local chat read-only when offline".

## Recommended stack

- **Store**: `node:sqlite` (`DatabaseSync`), WAL, in the runner worker_thread as the single writer, `locking_mode=EXCLUSIVE` is available as a hard single-writer guard but would block the main-process reader the bridge needs, so keep shared WAL with the worker as the only writer by convention and verify with a startup lock probe.
- **Encryption**: field-level AES-256-GCM per record, AAD `chat:position`, nonce per record, 32-byte data key; wrapped by `safeStorage` (async API) and by a first-run, unskippable recovery key; no search over ciphertext; local search by in-memory index built in the background. Interface kept narrow so a SQLCipher swap (raw key, ChaCha20) is possible if full-text search over all chats or metadata hiding becomes a requirement.
- **Durability**: `NORMAL` for progress items, `FULL` + `fullfsync=1` for checkpoint, finalize and message receipt; `owner_epoch` orphan detection, tool journal, interrupted-not-replayed.
- **Hub**: one hibernatable WebSocket per computer into a `DeviceHub` DO keyed by device id; runtime auto-response ping every 25 to 30 s; presence write to Postgres on connect, close and every 5 minutes; frames of at most 256 KB; credit window of 4 frames; explicit end and error frames; per-request first-byte (10 s) and idle (60 s) timeouts; edge-signed envelope verified on the computer; device client with a liveness watchdog and jittered exponential backoff (0.1 s to 30 s); never rely on server-initiated close.
- **Transit**: X25519 + HKDF-SHA256 + AES-256-GCM sealed box with the context bound in the AAD, attachments encrypted client-side with the content key inside the payload.

## Design changes (amended in local-first-chats.md)

Edited, tightly: the owner-decision bullet on encryption (answers its open sub-question), 3.2 Engine (confirmed versions), 3.2 Pragmas (fsync policy), 3.2 Encryption table (verdicts and the keychain facts), 3.4 crash recovery (what was proven), 3.5 transport (frame, credit, end, liveness, cost), 3.6 sealed queue (format, TTL note), 3.7 search, section 7 first threat row, section 9 phase 0 and the riskiest assumptions, section 10 rows 1 and 13, section 11 cold start. The sections that now hold measured numbers say "[spike]".

## Riskiest remaining assumptions

1. **Power-loss durability** was not tested (only process kills). The fsync policy rests on documented SQLite and macOS behaviour; Windows and Linux fsync costs are unmeasured.
2. **Production Durable Object behaviour**: hibernation billing, the close-handshake behaviour, and 32 MiB limits are from docs and local emulation, not a real account. The server-initiated close anomaly may be a wrangler proxy artifact or a real hazard; the client must be robust to both.
3. **Reader duration cost** assumes a streamed read pins the object for its whole life; if live reads move to a hibernatable viewer socket the cost drops, but a turn that emits frames every 500 ms never lets the object sleep, so the floor is the active-turn time.
4. **The desktop page's data layer** (design risk 1) is still unprototyped; it decides whether phase 2 is a switch or a rewrite. The bridge itself is fast (1 ms per page).
5. **Keychain behaviour on a signed, notarized build** across updates was reasoned from the code-signing requirement, not exercised; a first signed release should be tested for prompts after an update before the recovery-key step is relaxed.
6. **safeStorage sync API removal** in a future Electron breaks `host.ts` and the new store at once; move to the async API in phase 1.
7. **Memory of the in-memory search index** (75 MB for 169 MB of text in this synthetic corpus) may be larger on real text; measure on real chats before promising instant search.
8. Users accepting "web shows metadata only when the computer is off" (unchanged from the design).

## Recommended order for the real phases

1. Phase 1 store package on `node:sqlite` with the encrypted store, key lifecycle (async `safeStorage`, recovery key UI), fsync policy, backup via `VACUUM INTO`, and the crash harness from this spike promoted to a real test (kill at every boundary, WAL truncation). Dual-write behind the flag as designed.
2. Move `host.ts` to the async `safeStorage` API in the same phase.
3. Bridge `chats.*` and the local read path (phase 2), using commit-then-emit progress events on the existing `onTurnProgress` relay; prototype the page's data-layer switch first because it is the biggest unknown.
4. Phase 3 server metadata-only work (the canary scan stays the only credible proof).
5. DeviceHub (phase 4) together with the first-word push, as one socket: build it directly (skip the long-poll for production) with the frame protocol above; sealed queue in the same phase, with the TTL shortened to minutes per the owner decision.
6. Phase 5 moves and migration; offline shell and full-text search after phase 2 is stable.

## What I could not run

- **Windows and Linux**: no packaging, no `node:sqlite`, DPAPI, libsecret, NSIS or AppImage checks; only macOS arm64 (Electron 45.4.1) was exercised. Intel macOS and universal builds were not built.
- **Power-loss durability** and any real **network or synced folder** (no share available; iCloud and Dropbox were not touched).
- **A real Cloudflare account**: hibernation billing, production close semantics, request limits, real latencies and the cost table are docs plus local emulation.
- **A signed and notarized build** (the machine has a Developer ID but using it prompts for the signing key; the product `dist:dir` build signs only when allowed, so I built unsigned) and therefore the Keychain prompt behaviour across a real update.
- SQLCipher inside the packaged app (only loaded in the Electron 45 runtime unpackaged) and sqlite-wasm.
- The product web app's server build did not complete in this environment (`cloudflare:sockets`), so no end-to-end web-to-device test.
