// Preloaded in the app's main process: every process it starts, and each synchronous call that could block it, before and after.
const { isMainThread } = require("node:worker_threads");
if (isMainThread && process.versions.electron && process.type !== "utility" && !process.env.ELECTRON_RUN_AS_NODE && process.env.YT_TRAIL) {
	const fs = require("node:fs"), cp = require("node:child_process"), wt = require("node:worker_threads"), Module = require("node:module");
	const fd = fs.openSync(process.env.YT_TRAIL, "a");
	delete process.env.NODE_OPTIONS;
	const t0 = performance.now();
	const say = (s) => { try { fs.writeSync(fd, `${(performance.now() - t0).toFixed(1)} ${s}\n`); } catch {} };
	const around = (name, f) => function (...a) { say(`> ${name}`); try { return new.target ? Reflect.construct(f, a, new.target === wrap.get(f) ? f : new.target) : f.apply(this, a); } finally { say(`< ${name}`); } };
	const wrap = new Map();
	const W = (name, f) => { if (!wrap.has(f)) { const w = around(name, f); w.prototype = f.prototype; Object.setPrototypeOf(w, f); wrap.set(f, w); } return wrap.get(f); };
	const spawn = cp.ChildProcess.prototype.spawn;
	cp.ChildProcess.prototype.spawn = function (o) { say(`> spawn ${o.file} ${JSON.stringify((o.args ?? []).slice(1, 6)).slice(0, 200)}`); const r = spawn.call(this, o); say(`< spawn pid ${this.pid}`); return r; };
	fs.watch = W("fs.watch", fs.watch);
	wt.Worker = W("new Worker", wt.Worker);
	const load = Module._load; let proxy;
	Module._load = function (request, ...rest) {
		const real = load.call(this, request, ...rest);
		if (request !== "electron" && request !== "electron/main") return real;
		return (proxy ??= new Proxy(real, { get(target, key) {
			const v = target[key];
			if (key === "Tray") return W("new Tray", v);
			if (key === "Menu") { if (!v.__t) { v.__t = 1; for (const k of ["setApplicationMenu", "buildFromTemplate"]) v[k] = W(`Menu.${k}`, v[k]); } }
			if (key === "nativeImage" && !v.__t) { v.__t = 1; v.createFromPath = W("nativeImage.createFromPath", v.createFromPath); }
			if (key === "app" && !v.__t) { v.__t = 1; for (const k of ["setAboutPanelOptions", "setAsDefaultProtocolClient", "getLoginItemSettings", "setLoginItemSettings"]) if (v[k]) v[k] = W(`app.${k}`, v[k]); }
			return v;
		} }));
	};
	let last = performance.now();
	setInterval(() => { const n = performance.now(); if (n - last > 60) say(`. alive again after ${(n - last).toFixed(0)} ms`); last = n; }, 20).unref();
	setInterval(() => say("."), 250).unref();
	if (process.env.YT_BLOCK) setTimeout(() => { say("> blocked on purpose"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); }, 2500);
	say(`main ${process.pid} electron ${process.versions.electron}`);
}
