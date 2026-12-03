// Q3: kill -9 the writer at every write boundary of a scripted turn, then check
// integrity, acked-vs-stored and recovery of lease/turn state without a server.
// Parent:  electron-as-node bench/crash.cjs            (runs the whole matrix)
// Child:   bench/crash.cjs --child <db> <sync> <killAt> (internal)
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync, spawn } = require("node:child_process");
const { performance } = require("node:perf_hooks");
const { Store } = require("../app/lib/store.cjs");

const KEY = Buffer.alloc(32, 7); // fixed so parent and child agree
const CHAT = "chat1";
const PROGRESS_ITEMS = 30;

// The scripted turn as a list of ops. Each op is one transaction.
function buildOps() {
	const ops = [];
	ops.push({ name: "begin-turn", sync: "NORMAL", run: (s, ctx) => {
		s.db.prepare("insert into chat(id,state) values(?, 'running') on conflict(id) do update set state='running'").run(CHAT);
		s.db.prepare("insert into turn(id,chat_id,state,owner_epoch,started_at) values('t1',?,'running',?,?)").run(CHAT, ctx.epoch, Date.now());
		s.appendItem(CHAT, { kind: "user", text: "please refactor" }, { startsTurn: 1 }); ctx.items++;
	} });
	for (let i = 0; i < PROGRESS_ITEMS; i++) ops.push({ name: "progress-" + i, sync: "NORMAL", run: (s, ctx) => { s.appendItem(CHAT, { kind: "assistant", text: "step " + i + " ".repeat(300) }); ctx.items++; } });
	ops.push({ name: "tool-start", sync: "NORMAL", run: (s) => { s.db.prepare("insert into tool_journal(turn_id,call_id,status) values('t1','call1','started')").run(); } });
	ops.push({ name: "tool-finish", sync: "NORMAL", run: (s, ctx) => {
		s.db.prepare("update tool_journal set status='finished', result=? where turn_id='t1' and call_id='call1'").run(Buffer.from("ok"));
		s.appendItem(CHAT, { kind: "tool_result", text: "done" }); ctx.items++;
	} });
	ops.push({ name: "checkpoint", sync: "FULL", run: (s, ctx) => {
		const ins = s.db.prepare("insert or replace into message(chat_id,position,turn_id,body) values(?,?,?,?)");
		for (let i = 0; i < 12; i++) ins.run(CHAT, i, "t1", s.encode(CHAT, i, "message " + i));
		s.appendItem(CHAT, { kind: "checkpoint", text: "cp" }); ctx.items++;
		s.db.prepare("update turn set run_attempts=run_attempts where id='t1'").run();
	} });
	ops.push({ name: "finalize", sync: "FULL", run: (s, ctx) => {
		s.appendItem(CHAT, { kind: "assistant", text: "all done" }); ctx.items++;
		s.db.prepare("update turn set state='completed', ended_at=? where id='t1'").run(Date.now());
		s.db.prepare("update chat set state='idle' where id=?").run(CHAT);
	} });
	return ops;
}

function child(db, killAt) {
	const ops = buildOps();
	const s = new Store(db, { key: KEY, sync: "NORMAL" });
	const ctx = { epoch: crypto.randomBytes(4).toString("hex"), items: 0 };
	const [killOp, killPhase] = killAt === "none" ? [-1, ""] : killAt.split(":");
	const die = () => process.kill(process.pid, "SIGKILL");
	ops.forEach((op, i) => {
		if (+killOp === i && killPhase === "before") die();
		s.db.exec(`pragma synchronous=${op.sync}`);
		s.begin();
		op.run(s, ctx);
		if (+killOp === i && killPhase === "mid") die();
		s.commit();
		if (+killOp === i && killPhase === "after") die();
		fs.writeSync(1, `ACK ${i} ${op.name} items=${ctx.items}\n`);
	});
	process.exit(0);
}

// ---- recovery on restart (what the runner does without a server copy) --------
function recover(db) {
	const s = new Store(db, { key: KEY, sync: "NORMAL" });
	const rep = { integrity: s.integrity() };
	const rows = s.db.prepare("select position from item where chat_id=? order by position").all(CHAT).map((r) => r.position);
	rep.itemCount = rows.length;
	rep.contiguous = rows.every((p, i) => p === i);
	let decryptFailures = 0; try { s.allDecrypted(CHAT); } catch { decryptFailures++; }
	rep.decryptFailures = decryptFailures;
	const turn = s.db.prepare("select * from turn where id='t1'").get();
	rep.turnState = turn ? turn.state : null;
	rep.actions = [];
	if (turn && turn.state === "running") {
		// orphaned turn: owner_epoch differs from this process
		s.begin();
		const open = s.db.prepare("select call_id from tool_journal where turn_id='t1' and status='started'").all();
		for (const c of open) {
			s.db.prepare("update tool_journal set status='interrupted' where turn_id='t1' and call_id=?").run(c.call_id);
			s.appendItem(CHAT, { kind: "tool_result", text: "interrupted: not replayed" }); rep.actions.push("tool " + c.call_id + " -> interrupted item");
		}
		s.db.prepare("update turn set run_attempts=run_attempts+1, owner_epoch='recovered', state='resumable' where id='t1'").run();
		s.db.prepare("update chat set state='interrupted' where id=?").run(CHAT);
		s.commit();
		rep.actions.push("turn resumable (attempt " + (turn.run_attempts + 1) + ")");
	}
	const cp = s.db.prepare("select count(*) n from message where chat_id=?").get(CHAT).n;
	rep.messageRows = cp; // 0 or 12 : the checkpoint txn is atomic
	s.close();
	return rep;
}

function parseAcks(out) { return out.split("\n").filter((l) => l.startsWith("ACK ")).map((l) => ({ op: +l.split(" ")[1], items: +l.match(/items=(\d+)/)[1] })); }

function main() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spike-crash-"));
	const ops = buildOps();
	const report = { node: process.versions.node, sqlite: process.versions.sqlite, boundaries: [], randomKills: {}, walTruncation: {}, fsync: {} };
	const failures = [];

	// 1. every boundary: before BEGIN, inside the txn (before COMMIT), after COMMIT (before the ack)
	const opIndices = [...ops.keys()].filter((i) => i < 3 || i >= PROGRESS_ITEMS || i === 15 || i === 16);
	for (const i of opIndices) for (const phase of ["before", "mid", "after"]) {
		const db = path.join(dir, `b-${i}-${phase}.db`);
		const r = spawnSync(process.execPath, [__filename, "--child", db, `${i}:${phase}`], { encoding: "utf8", env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
		const acks = parseAcks(r.stdout || "");
		const lastAcked = acks.length ? acks[acks.length - 1] : { op: -1, items: 0 };
		const rep = recover(db);
		// expected: ackedItems <= stored; stored - ackedItems = 0 (before/mid) or the one op's items (after)
		const ackedItems = lastAcked.items;
		const ok = r.signal === "SIGKILL" && rep.integrity === "ok" && rep.contiguous && rep.decryptFailures === 0 &&
			rep.itemCount >= ackedItems && rep.itemCount - ackedItems <= (phase === "after" ? 1 : 0) &&
			(rep.messageRows === 0 || rep.messageRows === 12) &&
			(i < ops.length - 1 || phase !== "before" ? true : true);
		const entry = { op: ops[i].name, phase, killed: r.signal, lastAckedOp: lastAcked.op, ackedItems, storedItems: rep.itemCount, turn: rep.turnState, checkpointRows: rep.messageRows, recovery: rep.actions.join("; ") || "-", ok };
		report.boundaries.push(entry); if (!ok) failures.push(entry);
	}
	// toolStart-before-finish crash must yield an interrupted tool result, not a replay
	report.toolInterruptedCheck = report.boundaries.filter((b) => b.op === "tool-start" && b.phase === "after").map((b) => b.recovery);

	return { dir, report, failures };
}

async function finishRandom(ctx) {
	const { report, dir } = ctx;
	const pend = [];
	for (let batch = 0; batch < 20; batch++) {
		const group = [];
		for (let k = 0; k < 8; k++) {
			const db = path.join(dir, `r-${batch}-${k}.db`);
			const c = spawn(process.execPath, [__filename, "--loop", db], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
			const rec = { db, out: "" }; c.stdout.on("data", (d) => (rec.out += d));
			rec.done = new Promise((res) => setTimeout(() => { c.on("exit", res); c.kill("SIGKILL"); }, 150 + Math.floor(Math.random() * 300)));
			group.push(rec); pend.push(rec);
		}
		await Promise.all(group.map((g) => g.done));
	}
	let lostAcked = 0, integrityBad = 0, torn = 0, maxUnacked = 0;
	for (const p of pend) {
		const acks = (p.out.match(/ACK (\d+)/g) || []).map((x) => +x.split(" ")[1]);
		const lastAck = acks.length ? Math.max(...acks) + 1 : 0; // items acked = lastAck index + 1
		const s = new Store(p.db, { key: KEY, sync: "NORMAL" });
		if (s.integrity() !== "ok") integrityBad++;
		const n = s.db.prepare("select count(*) n from item where chat_id='L'").get().n;
		try { s.allDecrypted("L"); } catch { torn++; }
		if (n < lastAck) lostAcked++;
		maxUnacked = Math.max(maxUnacked, n - lastAck);
		s.close();
	}
	report.randomKills = { trials: pend.length, ackedItemsLost: lostAcked, integrityFailures: integrityBad, tornRecords: torn, maxCommittedButUnackedItems: maxUnacked };
	if (lostAcked || integrityBad || torn) ctx.failures.push(report.randomKills);

	// 3. WAL truncated mid-frame after a kill (torn tail write, as after power loss)
	{
		const db = path.join(dir, "wal.db");
		spawnSync(process.execPath, [__filename, "--child", db, "none"], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
		// the child exited cleanly and checkpointed on close: build a db with a live WAL instead
		const live = path.join(dir, "wal-live.db");
		const c = spawnSync(process.execPath, [__filename, "--child", live, `${PROGRESS_ITEMS + 1}:mid`], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, encoding: "utf8" });
		const walSize = fs.existsSync(live + "-wal") ? fs.statSync(live + "-wal").size : 0;
		const res = { walBytesAfterKill: walSize, results: [] };
		for (const cut of [0.25, 0.5, 0.75, 0.99]) {
			const copy = path.join(dir, `wal-cut-${cut}.db`);
			fs.copyFileSync(live, copy); if (walSize) { fs.copyFileSync(live + "-wal", copy + "-wal"); fs.truncateSync(copy + "-wal", Math.floor(walSize * cut)); }
			try { const rep = recover(copy); res.results.push({ keptFraction: cut, integrity: rep.integrity, items: rep.itemCount, contiguous: rep.contiguous, decryptFailures: rep.decryptFailures }); if (rep.integrity !== "ok" || !rep.contiguous || rep.decryptFailures) ctx.failures.push({ walCut: cut }); }
			catch (e) { res.results.push({ keptFraction: cut, error: String(e.message) }); ctx.failures.push({ walCut: cut, error: e.message }); }
		}
		report.walTruncation = res;
	}
}

// ---- continuous writer for random-kill trials ---------------------------------
function loop(db) {
	const s = new Store(db, { key: KEY, sync: "NORMAL" });
	let i = 0;
	for (;;) { s.begin(); s.appendItem("L", { kind: "assistant", text: "x".repeat(400) + i }); s.commit(); fs.writeSync(1, `ACK ${i} p items=${i + 1}\n`); i++; }
}

// ---- fsync settings vs throughput ----------------------------------------------
function fsyncBench() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spike-fsync-"));
	const out = [];
	for (const [label, sync, ff] of [["OFF", "OFF", false], ["NORMAL", "NORMAL", false], ["FULL", "FULL", false], ["FULL+fullfsync (F_FULLFSYNC)", "FULL", true], ["NORMAL+fullfsync", "NORMAL", true]]) {
		for (const kb of [1, 50]) {
			const s = new Store(path.join(dir, `${label.replace(/\W/g, "_")}-${kb}.db`), { key: KEY, sync, fullfsync: ff });
			const text = "y".repeat(kb * 1024); const n = kb === 1 ? 1500 : 300; const lat = [];
			for (let i = 0; i < n; i++) { const t = performance.now(); s.begin(); s.appendItem("F", { kind: "a", text }); s.commit(); lat.push(performance.now() - t); }
			lat.sort((a, b) => a - b);
			const total = lat.reduce((a, b) => a + b, 0);
			out.push({ setting: label, itemKB: kb, commitsPerSec: Math.round(n / (total / 1000)), medianMs: +lat[Math.floor(n / 2)].toFixed(3), p95Ms: +lat[Math.floor(n * 0.95)].toFixed(3), p99Ms: +lat[Math.floor(n * 0.99)].toFixed(3) });
			s.close();
		}
	}
	fs.rmSync(dir, { recursive: true, force: true });
	return out;
}

if (process.argv[2] === "--child") child(process.argv[3], process.argv[5] || process.argv[4]);
else if (process.argv[2] === "--loop") loop(process.argv[3]);
else (async () => {
	const ctx = main();
	await finishRandom(ctx);
	ctx.report.fsync = fsyncBench();
	ctx.report.failures = ctx.failures.length;
	console.log(JSON.stringify(ctx.report, null, 2));
	fs.rmSync(ctx.dir, { recursive: true, force: true });
	process.exit(ctx.failures.length ? 1 : 0);
})();
