// Q2: field-level AES-256-GCM cost. Run with the Electron binary as node (same
// BoringSSL and node:sqlite as the packaged app):  see spike/README.md
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { performance } = require("node:perf_hooks");
const { Store } = require("../app/lib/store.cjs");
const { makeItems, text, rng } = require("../app/lib/items.cjs");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spike-crypto-"));
const key = crypto.randomBytes(32);
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const p95 = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length * 0.95)];
const out = { node: process.versions.node, electron: process.versions.electron, openssl: process.versions.openssl };
const mb = (n) => +(n / 1048576).toFixed(1);

// 1. per-size write and read
out.bySize = [];
for (const kb of [1, 10, 50, 200]) {
	const res = { kb };
	for (const enc of [false, true]) {
		const s = new Store(path.join(dir, `s${kb}-${enc}.db`), { key: enc ? key : null, sync: "NORMAL" });
		const n = kb >= 50 ? 150 : 1000;
		const items = makeItems(n, 3, kb * 1024);
		const wl = [];
		for (const it of items) { const t = performance.now(); s.begin(); s.appendItem("c", it); s.commit(); wl.push(performance.now() - t); }
		const t = performance.now(); s.begin(); const b = makeItems(n, 4, kb * 1024); for (const it of b) s.appendItem("d", it); s.commit(); const batchMs = performance.now() - t;
		const rl = [];
		for (let i = 0; i < n; i += 1) { const t2 = performance.now(); s.page("c", { before: i + 1, limit: 1 }); rl.push(performance.now() - t2); }
		res[enc ? "encrypted" : "plain"] = {
			singleCommitWriteMs: { median: +med(wl).toFixed(3), p95: +p95(wl).toFixed(3) },
			batchedWriteItemsPerSec: Math.round(n / (batchMs / 1000)),
			batchedWriteMBps: +((n * kb) / 1024 / (batchMs / 1000)).toFixed(1),
			readOneMs: { median: +med(rl).toFixed(3), p95: +p95(rl).toFixed(3) },
		};
		s.close();
	}
	out.bySize.push(res);
}

// 2. open a 2,000-item thread
{
	const items = makeItems(2000, 7);
	out.thread2000 = { plaintextMB: mb(items.reduce((a, i) => a + i.text.length, 0)) };
	for (const enc of [false, true]) {
		const p = path.join(dir, `t-${enc}.db`);
		const s = new Store(p, { key: enc ? key : null, sync: "OFF" });
		s.begin(); for (const it of items) s.appendItem("t", it); s.commit();
		const dbBytes = fs.statSync(p).size; s.close();
		const s2 = new Store(p, { key: enc ? key : null, sync: "NORMAL" });
		if (global.gc) global.gc();
		const m0 = process.memoryUsage();
		const lat = [];
		for (let i = 0; i < 10; i++) { const t = performance.now(); const rows = s2.page("t", { limit: 2000, parse: true }); lat.push(performance.now() - t); if (i === 9) out.thread2000[enc ? "enc_rows" : "plain_rows"] = rows.length; }
		const m1 = process.memoryUsage();
		const last100 = []; for (let i = 0; i < 50; i++) { const t = performance.now(); s2.page("t", { limit: 100, parse: true }); last100.push(performance.now() - t); }
		out.thread2000[enc ? "encrypted" : "plain"] = { dbMB: mb(dbBytes), openAll2000Ms: { median: +med(lat).toFixed(1), p95: +p95(lat).toFixed(1) }, latestPage100Ms: +med(last100).toFixed(2), heapDeltaMB: mb(m1.heapUsed - m0.heapUsed), rssDeltaMB: mb(m1.rss - m0.rss) };
		s2.close();
	}
}

// 3. raw AES-GCM throughput in this runtime
{
	const buf = crypto.randomBytes(1 << 20); const { seal, open } = require("../app/lib/store.cjs");
	let t = performance.now(); let rec; for (let i = 0; i < 200; i++) rec = seal(key, buf, "a"); const enc = 200 / ((performance.now() - t) / 1000);
	t = performance.now(); for (let i = 0; i < 200; i++) open(key, rec, "a"); const dec = 200 / ((performance.now() - t) / 1000);
	out.aesGcmMBps = { encrypt: Math.round(enc), decrypt: Math.round(dec) };
}

// 4. search over encrypted content: 30,000 items (~60 MB plaintext) across 300 chats
{
	const N = 30000, chats = 300;
	const r = rng(99);
	const items = makeItems(N, 11);
	const needle = "zebrafish_42";
	for (const i of [7, 9000, 25000]) items[i].text += " " + needle;
	const sBlind = new Store(path.join(dir, "blind.db"), { key, sync: "OFF", blindIndex: true });
	const sNo = new Store(path.join(dir, "noindex.db"), { key, sync: "OFF" });
	const sPlain = new Store(path.join(dir, "plain-search.db"), { sync: "OFF" });
	let t = performance.now(); sNo.begin(); items.forEach((it, i) => sNo.appendItem("c" + (i % chats), it)); sNo.commit(); const wNo = performance.now() - t;
	t = performance.now(); sBlind.begin(); items.forEach((it, i) => sBlind.appendItem("c" + (i % chats), it)); sBlind.commit(); const wBlind = performance.now() - t;
	sPlain.begin(); items.forEach((it, i) => sPlain.appendItem("c" + (i % chats), it)); sPlain.commit();
	const plainMB = mb(items.reduce((a, i) => a + i.text.length, 0));
	out.search = { items: N, plaintextMB: plainMB, writeAllMs: { encNoIndex: Math.round(wNo), encBlindIndex: Math.round(wBlind) }, dbMB: { encNoIndex: mb(fs.statSync(path.join(dir, "noindex.db")).size), encBlindIndex: mb(fs.statSync(path.join(dir, "blind.db")).size), plain: mb(fs.statSync(path.join(dir, "plain-search.db")).size) } };

	// (a) in-memory decrypted inverted index, built at startup
	if (global.gc) global.gc();
	const rss0 = process.memoryUsage().rss, h0 = process.memoryUsage().heapUsed;
	t = performance.now();
	const index = new Map();
	for (let c = 0; c < chats; c++) for (const row of sNo.allDecrypted("c" + c)) {
		for (const tok of new Set(row.text.toLowerCase().match(/[a-z0-9_]{3,40}/g) ?? [])) { let a = index.get(tok); if (!a) index.set(tok, (a = [])); a.push(c * 1e6 + row.position); }
	}
	const buildMs = performance.now() - t;
	const h1 = process.memoryUsage().heapUsed;
	t = performance.now(); let hits; for (let i = 0; i < 1000; i++) hits = index.get(needle); const q = (performance.now() - t) / 1000;
	out.search.inMemoryIndex = { buildMs: Math.round(buildMs), heapMB: mb(h1 - h0), tokens: index.size, queryMs: +q.toFixed(4), hits: hits.length, note: "built once per launch (or persisted encrypted); substring/prefix needs a scan of the token map" };

	// (b) decrypt-and-scan every query, no index
	t = performance.now(); let found = 0; for (let c = 0; c < chats; c++) for (const row of sNo.allDecrypted("c" + c)) if (row.text.includes(needle)) found++;
	out.search.decryptScanPerQuery = { ms: Math.round(performance.now() - t), hits: found };

	// (c) blind (HMAC) token index stored in the file
	t = performance.now(); let bh; for (let i = 0; i < 200; i++) bh = sBlind.searchBlind(needle); const qb = (performance.now() - t) / 200;
	out.search.blindIndex = { queryMs: +qb.toFixed(3), hits: bh.length, indexRows: sBlind.db.prepare("select count(*) n from tok").get().n, note: "exact whole-word match only (no prefix, no phrase, no ranking); leaks per-token frequency and co-occurrence to anyone holding the file" };

	// (d) plaintext FTS5 baseline (what whole-file SQLCipher would keep)
	try {
		const { DatabaseSync } = require("node:sqlite");
		const d = new DatabaseSync(path.join(dir, "fts.db"));
		d.exec("create virtual table f using fts5(body)");
		const ins = d.prepare("insert into f(body) values(?)");
		t = performance.now(); d.exec("begin"); for (const it of items) ins.run(it.text); d.exec("commit"); const fw = performance.now() - t;
		t = performance.now(); let fh; for (let i = 0; i < 200; i++) fh = d.prepare("select rowid from f where f match ?").all(needle); const fq = (performance.now() - t) / 200;
		out.search.fts5Plain = { available: true, buildMs: Math.round(fw), queryMs: +fq.toFixed(3), hits: fh.length, dbMB: mb(fs.statSync(path.join(dir, "fts.db")).size) };
	} catch (e) { out.search.fts5Plain = { available: false, error: String(e.message) }; }
	sNo.close(); sBlind.close(); sPlain.close();
}

console.log(JSON.stringify(out, null, 2));
fs.rmSync(dir, { recursive: true, force: true });
