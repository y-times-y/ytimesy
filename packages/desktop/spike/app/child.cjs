// Runs as a worker_thread (workerData) or an Electron utilityProcess (parentPort).
"use strict";
const { performance } = require("node:perf_hooks");
const isWorker = (() => { try { return require("node:worker_threads").isMainThread === false; } catch { return false; } })();
const wt = require("node:worker_threads");

function send(m) { if (isWorker) wt.parentPort.postMessage(m); else process.parentPort.postMessage(m); }
function onMessage(fn) {
	if (isWorker) { fn(wt.workerData); } else process.parentPort.once("message", (e) => fn(e.data));
}

onMessage((job) => {
	const t0 = performance.now();
	const { Store } = require("./lib/store.cjs");
	const t1 = performance.now();
	const out = { role: job.role, kind: isWorker ? "worker_thread" : "utilityProcess", pid: process.pid, requireMs: t1 - t0, versions: { node: process.versions.node, sqlite: process.versions.sqlite, electron: process.versions.electron } };
	try {
		const s = new Store(job.db, { sync: "NORMAL", locking: job.locking });
		out.openMs = performance.now() - t1;
		const end = Date.now() + (job.ms ?? 3000);
		let ops = 0, busy = 0, other = 0, lastErr = null;
		while (Date.now() < end) {
			try {
				if (job.role === "writer") {
					s.begin();
					s.appendItem("c1", { kind: "assistant", text: "w".repeat(500) + ops });
					s.commit();
				} else if (job.role === "reader") {
					s.page("c1", { limit: 50 });
				}
				ops++;
			} catch (e) {
				if (/locked|busy/i.test(String(e.message))) busy++; else { other++; lastErr = String(e.message); }
				try { s.rollback(); } catch {}
			}
		}
		out.ops = ops; out.busy = busy; out.other = other; out.lastErr = lastErr;
		out.integrity = s.integrity();
		s.close();
	} catch (e) { out.error = String(e.message); }
	send(out);
	if (!isWorker) process.exit(0);
});
