// Spike harness, packaged with electron-builder (asar on, default fuses except
// what the spike needs). Mode comes from SPIKE_MODE; results go to SPIKE_OUT.
"use strict";
const t_start = process.uptime() * 1000; // ms since process start when main.cjs began
const { app, BrowserWindow, ipcMain, utilityProcess, safeStorage } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const crypto = require("node:crypto");
const { Worker } = require("node:worker_threads");
const { performance } = require("node:perf_hooks");

const MODE = process.env.SPIKE_MODE || "q1";
const DIR = process.env.SPIKE_DIR || fs.mkdtempSync(path.join(os.tmpdir(), "spike-"));
const OUT = process.env.SPIKE_OUT || path.join(DIR, `${MODE}.json`);
if (process.env.SPIKE_MOCK_KEYCHAIN === "1") app.commandLine.appendSwitch("use-mock-keychain");
app.setPath("userData", path.join(DIR, "userData"));
const result = { mode: MODE, versions: { electron: process.versions.electron, node: process.versions.node, sqlite: process.versions.sqlite, modules: process.versions.modules, chrome: process.versions.chrome }, packaged: app.isPackaged, platform: process.platform, arch: process.arch };
const finish = () => { fs.writeFileSync(OUT, JSON.stringify(result, null, 2)); app.exit(0); };
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const p95 = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length * 0.95)];

function runChild(kind, job) {
	return new Promise((resolve) => {
		if (kind === "worker") {
			const w = new Worker(path.join(__dirname, "child.cjs"), { workerData: job });
			w.once("message", (m) => { resolve(m); w.terminate(); });
			w.once("error", (e) => resolve({ error: String(e) }));
		} else {
			const u = utilityProcess.fork(path.join(__dirname, "child.cjs"));
			u.once("message", (m) => resolve(m));
			u.once("exit", (c) => resolve({ error: `exit ${c}` }));
			u.postMessage(job);
		}
	});
}

async function q1() {
	const t0 = performance.now();
	const { Store } = require("./lib/store.cjs");
	result.requireSqliteMs = performance.now() - t0;
	const dbPath = path.join(DIR, "chats.db");
	const t1 = performance.now();
	const s = new Store(dbPath, { sync: "NORMAL" });
	result.openAndSchemaMs = performance.now() - t1;
	result.walMode = s.db.prepare("pragma journal_mode").get().journal_mode;
	result.sqliteVersion = s.db.prepare("select sqlite_version() v").get().v;
	s.begin(); s.appendItem("c1", { kind: "user", text: "seed" }); s.commit();
	s.close();

	// asar: a db shipped inside app.asar versus asarUnpack; plus a db created in userData.
	result.asar = {};
	for (const name of ["fixture.db", "fixture-unpacked.db"]) {
		let p = path.join(__dirname, name);
		if (name === "fixture-unpacked.db") result.asar.unpackedViaAsarPath = (() => { try { const { DatabaseSync } = require("node:sqlite"); new DatabaseSync(p, { readOnly: true }).close(); return true; } catch (e) { return String(e.message); } })();
		if (name === "fixture-unpacked.db") p = p.replace("app.asar", "app.asar.unpacked");
		try {
			const { DatabaseSync } = require("node:sqlite");
			const d = new DatabaseSync(p, { readOnly: true });
			result.asar[name] = { path: p.replace(/.*\/Resources/, "Resources"), opens: true, rows: d.prepare("select count(*) n from t").get().n };
			d.close();
		} catch (e) { result.asar[name] = { path: p.replace(/.*\/Resources/, "Resources"), opens: false, error: String(e.message) }; }
	}
	// cross-process: main writes, worker_thread + utilityProcess read, plus a second writer in a utilityProcess.
	const jobs = [
		runChild("worker", { role: "reader", db: dbPath, ms: 3000 }),
		runChild("utility", { role: "reader", db: dbPath, ms: 3000 }),
		runChild("utility", { role: "writer", db: dbPath, ms: 3000 }),
	];
	const s2 = new Store(dbPath, { sync: "NORMAL" });
	let mainOps = 0, mainBusy = 0;
	const end = Date.now() + 3000;
	while (Date.now() < end) {
		try { s2.begin(); s2.appendItem("c1", { kind: "assistant", text: "m".repeat(500) }); s2.commit(); mainOps++; } catch (e) { mainBusy++; try { s2.rollback(); } catch {} }
		await new Promise((r) => setImmediate(r)); // let child messages flow
	}
	const kids = await Promise.all(jobs);
	result.concurrent = { main_writer: { ops: mainOps, busy: mainBusy }, children: kids, finalIntegrity: s2.integrity(), finalItems: s2.db.prepare("select count(*) n from item").get().n };
	s2.close();

	// exclusive locking: the second opener must fail (single-writer guard) and the first must keep working.
	const exPath = path.join(DIR, "excl.db");
	const a = new Store(exPath, { locking: "EXCLUSIVE" });
	a.begin(); a.appendItem("c1", { kind: "user", text: "x" }); a.commit();
	let second;
	try { const b = new Store(exPath, {}); b.page("c1"); second = "opened (not exclusive)"; b.close(); } catch (e) { second = "refused: " + e.message; }
	result.exclusive = { secondOpener: second, shmFileExists: fs.existsSync(exPath + "-shm") };
	a.close();
}

async function cold() {
	// How much does node:sqlite add to startup? SPIKE_SQLITE=1 opens a store with the real pragmas.
	const ready = performance.now();
	result.uptimeAtReadyMs = process.uptime() * 1000;
	if (process.env.SPIKE_SQLITE === "1") {
		const t0 = performance.now();
		const { Store } = require("./lib/store.cjs");
		const s = new Store(path.join(DIR, "cold.db"), { sync: "NORMAL" });
		s.page("c1", { limit: 20 });
		result.sqliteInitMs = performance.now() - t0;
		s.close();
	}
	result.uptimeAtDoneMs = process.uptime() * 1000;
}

async function keychain() {
	// Phases (SPIKE_PHASE): create | open | recover. State lives in SPIKE_DIR across launches.
	const keys = require("./lib/keys.cjs");
	const { Store } = require("./lib/store.cjs");
	const phase = process.env.SPIKE_PHASE || "create";
	const wrapFile = path.join(DIR, "keychain.blob"), metaFile = path.join(DIR, "recovery.json"), dbFile = path.join(DIR, "enc.db");
	const wrap = (k) => safeStorage.encryptString(k.toString("hex"));
	const unwrap = (b) => Buffer.from(safeStorage.decryptString(b), "hex");
	const t0 = performance.now();
	result.phase = phase;
	result.available = safeStorage.isEncryptionAvailable();
	result.backend = process.platform === "linux" ? safeStorage.getSelectedStorageBackend() : "n/a";
	if (phase === "create") {
		const t1 = performance.now();
		const m = keys.create(wrap);
		result.firstWrapMs = performance.now() - t1;
		fs.writeFileSync(wrapFile, m.keychainBlob);
		fs.writeFileSync(metaFile, JSON.stringify({ recoveryWrap: m.recoveryWrap.toString("base64"), keyCheck: m.keyCheck.toString("base64") }));
		fs.writeFileSync(path.join(DIR, "recovery-key.txt"), m.recoveryKeyText);
		const s = new Store(dbFile, { key: m.dataKey });
		s.begin(); for (let i = 0; i < 50; i++) s.appendItem("c1", { kind: "user", text: "secret message " + i }); s.commit(); s.close();
		result.recoveryKeyShape = m.recoveryKeyText.replace(/[A-Z2-7]/g, "X");
	} else {
		const meta = JSON.parse(fs.readFileSync(metaFile));
		let dataKey = null;
		const t1 = performance.now();
		try { dataKey = keys.unlockWithKeychain(fs.readFileSync(wrapFile), unwrap); keys.verify(dataKey, Buffer.from(meta.keyCheck, "base64")); result.keychainUnlock = "ok"; result.unwrapMs = performance.now() - t1; }
		catch (e) { dataKey = null; result.keychainUnlock = "failed: " + String(e.message).slice(0, 80); }
		if (!dataKey && phase === "recover") {
			try { keys.unlockWithRecovery(Buffer.from(meta.recoveryWrap, "base64"), "YTY1-AAAA-AAAA"); result.wrongRecovery = "accepted (BAD)"; } catch (e) { result.wrongRecovery = "rejected: " + e.message; }
			const typo = fs.readFileSync(path.join(DIR, "recovery-key.txt"), "utf8"); const mangled = typo.slice(0, 8) + (typo[8] === "A" ? "B" : "A") + typo.slice(9);
			try { keys.unlockWithRecovery(Buffer.from(meta.recoveryWrap, "base64"), mangled); result.typoRecovery = "accepted (BAD)"; } catch (e) { result.typoRecovery = "rejected: " + e.message; }
			const t2 = performance.now();
			dataKey = keys.unlockWithRecovery(Buffer.from(meta.recoveryWrap, "base64"), fs.readFileSync(path.join(DIR, "recovery-key.txt"), "utf8"));
			result.recoveryUnlockMs = performance.now() - t2;
			fs.writeFileSync(wrapFile, wrap(dataKey)); // re-wrap under the new keychain key
			result.rewrapped = true;
		}
		if (dataKey) { const s = new Store(dbFile, { key: dataKey }); const rows = s.page("c1", { limit: 100 }); result.rowsReadable = rows.length; result.sample = rows[0].item.slice(0, 40); s.close(); }
		else result.rowsReadable = 0;
		try { const s = new Store(dbFile, { key: crypto.randomBytes(32) }); s.page("c1"); result.wrongKeyRead = "decrypted (BAD)"; } catch (e) { result.wrongKeyRead = "refused: " + e.code; }
	}
	const lat = [];
	for (let i = 0; i < 200; i++) { const t = performance.now(); const w = safeStorage.encryptString("x".repeat(64)); safeStorage.decryptString(w); lat.push(performance.now() - t); }
	result.repeatEncDecMs = { median: median(lat), p95: p95(lat), first: lat[0] };
	result.totalMs = performance.now() - t0;
}


// ---- q7: what happens offline -----------------------------------------------
async function offline() {
	const http = require("node:http");
	const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
	const SW = `const C='shell-v1';self.addEventListener('install',e=>e.waitUntil(caches.open(C).then(c=>c.addAll(['/','/assets/app-abc123.js']))));self.addEventListener('activate',e=>e.waitUntil(clients.claim()));self.addEventListener('fetch',e=>{if(e.request.mode==='navigate')e.respondWith(fetch(e.request).catch(()=>caches.match('/')));else e.respondWith(caches.match(e.request).then(r=>r||fetch(e.request)))})`;
	const phase = async (name, port, { cache, sw }) => {
		const server = http.createServer((req, res) => {
			const u = req.url.split("?")[0];
			if (u === "/" || u.startsWith("/some")) { res.writeHead(200, { "content-type": "text/html", "cache-control": cache }); return res.end(`<!doctype html><title>shell</title><body>SHELL<script src="/assets/app-abc123.js"></script>${sw ? "<script>navigator.serviceWorker.register('/sw.js').then(()=>window.__sw='registered').catch(e=>window.__sw='error: '+e.message)</script>" : ""}`); }
			if (u === "/assets/app-abc123.js") { res.writeHead(200, { "content-type": "text/javascript", "cache-control": "public, max-age=31536000, immutable" }); return res.end("document.title='app-loaded'"); }
			if (u === "/sw.js") { res.writeHead(200, { "content-type": "text/javascript" }); return res.end(SW); }
			res.writeHead(404); res.end();
		});
		await new Promise((r) => server.listen(port, "127.0.0.1", r));
		const win = new BrowserWindow({ show: false, webPreferences: { partition: `persist:q7-${name}-${Date.now()}` } });
		const load = (url) => new Promise((resolve) => {
			const wc = win.webContents; const t = Date.now();
			const fin = async () => { wc.off("did-fail-load", fail); resolve({ ok: true, title: wc.getTitle(), ms: Date.now() - t }); };
			const fail = (_e, code, desc) => { wc.off("did-finish-load", fin); resolve({ ok: false, code, desc, ms: Date.now() - t }); };
			wc.once("did-finish-load", fin); wc.once("did-fail-load", fail); win.loadURL(url);
		});
		const base = `http://127.0.0.1:${port}`;
		const r = {};
		r.online = await load(base + "/");
		if (sw) { await sleep(1500); r.swRegister = await win.webContents.executeJavaScript("window.__sw"); await load(base + "/"); r.controlled = await win.webContents.executeJavaScript("!!navigator.serviceWorker.controller"); }
		server.closeAllConnections(); await new Promise((r2) => server.close(r2)); await sleep(300);
		r.offlineSameUrl = await load(base + "/");
		await sleep(300);
		r.offlineOtherRoute = await load(base + "/some/route");
		result.offline[name] = r;
	};
	result.offline = {};
	await phase("A_today_ssr_no_store", 18791, { cache: "no-store", sw: false });
	await phase("B_html_cacheable_max_age_3600", 18792, { cache: "public, max-age=3600", sw: false });
	await phase("C_service_worker_shell", 18793, { cache: "no-store", sw: true });
}

// ---- q6: bridge latency ------------------------------------------------------
let storeWorker;
function storeCall(msg) {
	return new Promise((resolve) => {
		const id = Math.random();
		const on = (m) => { if (m.id === id) { storeWorker.off("message", on); resolve(m); } };
		storeWorker.on("message", on);
		storeWorker.postMessage({ ...msg, id });
	});
}
async function q6Setup() {
	const { Store } = require("./lib/store.cjs");
	const { makeItems } = require("./lib/items.cjs");
	const key = crypto.randomBytes(32);
	const dbPath = path.join(DIR, "q6.db");
	const s = new Store(dbPath, { key, sync: "OFF" });
	const items = makeItems(2000, 7);
	s.begin(); for (const it of items) s.appendItem("big", it); s.commit();
	result.q6 = { items: 2000, plaintextBytes: items.reduce((a, i) => a + i.text.length, 0), dbBytes: fs.statSync(dbPath).size };
	s.close();
	storeWorker = new Worker(path.join(__dirname, "store-worker.cjs"), { workerData: { db: dbPath, key: key.toString("hex") } });
	await new Promise((r) => storeWorker.once("message", r));
	const direct = new Store(dbPath, { key, sync: "NORMAL" });
	ipcMain.handle("page", async (_e, { route, limit, parse }) => {
		const t = performance.now();
		if (route === "main") { const rows = direct.page("big", { limit, parse }); return { rows, mainMs: performance.now() - t }; }
		const r = await storeCall({ op: "page", limit, parse });
		return { rows: r.rows, mainMs: performance.now() - t, workerMs: r.ms };
	});
	ipcMain.handle("done", (_e, data) => { result.q6.renderer = data; direct.close(); storeWorker.terminate(); finish(); });
	// streaming: worker appends an item and tells main; main forwards to the renderer
	ipcMain.handle("stream", async (_e, { count }) => {
		const lat = [];
		for (let i = 0; i < count; i++) {
			const sent = Date.now();
			const r = await storeCall({ op: "append", text: "stream item " + i + " ".repeat(800) });
			win.webContents.send("progress", { position: r.position, sent, item: r.item });
			await new Promise((r2) => setTimeout(r2, 50));
		}
		return lat;
	});
	const win = new BrowserWindow({ show: false, webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true } });
	await win.loadFile(path.join(__dirname, "page.html"));
}

app.whenReady().then(async () => {
	try {
		result.timing = { mainStartUptimeMs: t_start, readyUptimeMs: process.uptime() * 1000 };
		if (MODE === "q1") await q1();
		else if (MODE === "cold") await cold();
		else if (MODE === "keychain") await keychain();
		else if (MODE === "offline") await offline();
		else if (MODE === "q6") { await q6Setup(); return; }
	} catch (e) { result.error = String(e.stack || e); }
	finish();
});
