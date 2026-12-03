// The runner-worker stand-in: owns the encrypted store, answers main over postMessage.
"use strict";
const { parentPort, workerData } = require("node:worker_threads");
const { performance } = require("node:perf_hooks");
const { Store } = require("./lib/store.cjs");
const s = new Store(workerData.db, { key: Buffer.from(workerData.key, "hex"), sync: "NORMAL" });
parentPort.on("message", (m) => {
	if (m.op === "page") {
		const t = performance.now();
		const rows = s.page("big", { limit: m.limit, parse: m.parse });
		parentPort.postMessage({ id: m.id, rows, ms: performance.now() - t });
	} else if (m.op === "append") {
		s.begin();
		const item = { kind: "assistant", text: m.text };
		const position = s.appendItem("big", item);
		s.commit();
		parentPort.postMessage({ id: m.id, position, item });
	}
});
parentPort.postMessage({ ready: true });
