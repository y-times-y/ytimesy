// Q2 alternative: whole-file SQLCipher via better-sqlite3-multiple-ciphers (N-API prebuilds).
// Install it OUTSIDE the repo and point NODE_PATH at it (see README): this spike does not add it to package.json.
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { performance } = require("node:perf_hooks");
const Database = require("better-sqlite3-multiple-ciphers");
const { makeItems } = require("../app/lib/items.cjs");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spike-cipher-"));
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const mb = (n) => +(n / 1048576).toFixed(1);
const out = { lib: require("better-sqlite3-multiple-ciphers/package.json").version, electron: process.versions.electron, node: process.versions.node };
const SCHEMA = "create table if not exists item(chat_id text, position integer, body text, primary key(chat_id,position)) without rowid";

function open(file, mode, keyHex) {
	const t = performance.now();
	const d = new Database(file);
	if (mode === "sqlcipher-pass") { d.pragma("cipher='sqlcipher'"); d.pragma("legacy=4"); d.pragma(`key='${keyHex}'`); } // passphrase: PBKDF2 256k rounds
	if (mode === "sqlcipher-raw") { d.pragma("cipher='sqlcipher'"); d.pragma("legacy=4"); d.pragma(`key="x'${keyHex}'"`); } // raw key: no KDF
	if (mode === "chacha-raw") { d.pragma(`key="x'${keyHex}'"`); } // library default (ChaCha20-Poly1305), raw key
	d.pragma("journal_mode=WAL"); d.pragma("synchronous=NORMAL");
	d.exec(SCHEMA);
	return { d, openMs: performance.now() - t };
}

const keyHex = crypto.randomBytes(32).toString("hex");
const items = makeItems(2000, 7);
out.modes = {};
for (const mode of ["plain", "sqlcipher-raw", "sqlcipher-pass", "chacha-raw"]) {
	const f = path.join(dir, mode + ".db");
	const { d, openMs } = open(f, mode, keyHex);
	const ins = d.prepare("insert into item values(?,?,?)");
	const lat = [];
	for (let i = 0; i < 500; i++) { const t = performance.now(); d.exec("begin immediate"); ins.run("s", i, JSON.stringify(items[i])); d.exec("commit"); lat.push(performance.now() - t); }
	let t = performance.now(); d.exec("begin"); for (let i = 0; i < 2000; i++) ins.run("t", i, JSON.stringify(items[i])); d.exec("commit"); const batch = performance.now() - t;
	d.pragma("wal_checkpoint(TRUNCATE)");
	const rd = []; const sel = d.prepare("select position, body from item where chat_id='t' order by position");
	for (let i = 0; i < 10; i++) { t = performance.now(); sel.all(); rd.push(performance.now() - t); }
	const pg = d.prepare("select position, body from item where chat_id='t' order by position desc limit 100"); const pl = [];
	for (let i = 0; i < 50; i++) { t = performance.now(); pg.all(); pl.push(performance.now() - t); }
	out.modes[mode] = { openMs: +openMs.toFixed(1), singleCommitWriteMsMedian: +med(lat).toFixed(3), batched2000Ms: Math.round(batch), open2000ThreadMs: +med(rd).toFixed(1), latestPage100Ms: +med(pl).toFixed(2), dbMB: mb(fs.statSync(f).size) };
	d.close();
	// is the file really opaque?
	if (mode !== "plain") out.modes[mode].fileLooksEncrypted = !fs.readFileSync(f).subarray(0, 16).toString("latin1").startsWith("SQLite format 3");
}

// FTS5 over an encrypted file (the thing field-level encryption cannot give)
{
	const f = path.join(dir, "fts.db");
	const { d } = open(f, "sqlcipher-raw", keyHex);
	try {
		d.exec("create virtual table f using fts5(body)");
		const all = makeItems(30000, 11); all[9000].body = "";
		const ins = d.prepare("insert into f(body) values(?)");
		let t = performance.now(); d.exec("begin"); all.forEach((it, i) => ins.run(it.text + (i === 9000 ? " zebrafish_42" : ""))); d.exec("commit");
		const build = performance.now() - t;
		t = performance.now(); let hits; for (let i = 0; i < 200; i++) hits = d.prepare("select rowid from f where f match 'zebrafish_42'").all();
		out.fts5OverSqlcipher = { buildMs: Math.round(build), queryMs: +((performance.now() - t) / 200).toFixed(3), hits: hits.length, dbMB: mb(fs.statSync(f).size) };
	} catch (e) { out.fts5OverSqlcipher = { error: String(e.message) }; }
	d.close();
}
console.log(JSON.stringify(out, null, 2));
fs.rmSync(dir, { recursive: true, force: true });
