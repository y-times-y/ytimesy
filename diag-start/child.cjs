// One start: three children, a worker, then the process's first fs.watch, all in one stretch (like the app).
const { spawn, execFile } = require("node:child_process");
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { Worker } = require("node:worker_threads");
const dir = fs.mkdtempSync(path.join(process.env.WATCH_TMP || os.tmpdir(), "w-"));
const env = { ...process.env, ELECTRON_RUN_AS_NODE: undefined };
delete env.ELECTRON_RUN_AS_NODE;
const kids = [[process.env.FAKE_CLAUDE, ["--version"]], [process.env.FAKE_CLAUDE, ["--version"]], ["git", ["--version"]]];
setTimeout(() => {
	let left = kids.length;
	for (const [f, a] of kids) execFile(f, a, { env }, () => { left--; done(); });
	const w = new Worker("require('node:fs').readdirSync('/'); require('node:child_process').execFile('git',['--version'],()=>{})", { eval: true });
	w.on("exit", () => { left--; done(); }); left++;
	const lag = Number(process.env.LAG || 0);
	const t0 = performance.now(); while (performance.now() - t0 < lag);
	const t = performance.now();
	const watcher = fs.watch(dir, () => {});
	const ms = performance.now() - t;
	function done() { if (left === 0) { watcher.close(); fs.rmdirSync(dir); console.log(ms.toFixed(2)); process.exit(0); } }
}, 5);
