// DeviceHub spike test runner. Starts `wrangler dev --local` on its own port,
// plays the computer (ws client) and web viewers (fetch), prints JSON.
//   node scripts/spike-device-hub/test/run.mjs [--only=name,name]
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const PORT = 18787;
const INSPECTOR = 18788;
const BASE = `http://127.0.0.1:${PORT}`;
const root = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../../..",
);
// wrangler walks UP from its config looking for .wrangler/deploy/config.json; a stray one in an
// ancestor checkout makes it refuse to start. Run from a private temp copy so the spike is hermetic.
const srcDir = path.join(root, "scripts/spike-device-hub");
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "spike-device-hub-"));
fs.cpSync(path.join(srcDir, "src"), path.join(cwd, "src"), { recursive: true });
fs.copyFileSync(
	path.join(srcDir, "wrangler.jsonc"),
	path.join(cwd, "wrangler.jsonc"),
);
const only = (process.argv.find((a) => a.startsWith("--only=")) ?? "")
	.slice(7)
	.split(",")
	.filter(Boolean);
const want = (n) => only.length === 0 || only.includes(n);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = {};
let wr;

function startWrangler() {
	return new Promise((resolve, reject) => {
		wr = spawn(
			path.join(root, "node_modules/.bin/wrangler"),
			[
				"dev",
				"--local",
				"--port",
				String(PORT),
				"--inspector-port",
				String(INSPECTOR),
				"--persist-to",
				path.join(cwd, ".state"),
			],
			{
				cwd,
				env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
				detached: true,
			},
		);
		let buf = "";
		const on = (d) => {
			buf += d;
			if (/Ready on/.test(buf)) resolve();
		};
		wr.stdout.on("data", on);
		wr.stderr.on("data", on);
		wr.on("exit", (c) => {
			if (!/Ready on/.test(buf))
				reject(new Error("wrangler exited " + c + "\n" + buf));
		});
		setTimeout(
			() => reject(new Error("wrangler start timeout\n" + buf)),
			60000,
		);
	});
}
// kill the whole process group: the wrangler wrapper, its node child and workerd
const stopWrangler = () =>
	new Promise((r) => {
		if (!wr) return r();
		const pid = wr.pid;
		try {
			process.kill(-pid, "SIGTERM");
		} catch {}
		setTimeout(() => {
			try {
				process.kill(-pid, "SIGKILL");
			} catch {}
			r();
		}, 1500);
	});

// ---- the computer ----------------------------------------------------------------
class Device {
	constructor(id, handler, opts = {}) {
		this.id = id;
		this.handler = handler;
		this.opts = opts;
		this.ws = null;
		this.log = [];
		this.attempts = 0;
		this.connectedAt = [];
		this.closes = [];
		this.stopped = false;
		this.pongs = 0;
		this.credits = new Map();
	}
	connect() {
		return new Promise((resolve) => {
			const ws = new WebSocket(
				`ws://127.0.0.1:${PORT}/device/${this.id}/connect`,
				{ headers: { authorization: "Bearer spike-device-token" } },
			);
			this.ws = ws;
			// Under `wrangler dev --local` the proxy never tears the TCP socket down after a server-initiated
			// close handshake (the client stays CLOSING). A real client must not depend on that: finish the close itself.
			const closing = setInterval(() => {
				if (ws.readyState === 2 && ws._closeFrameReceived) {
					ws.__serverClosed = Date.now();
					ws.terminate();
				}
				if (ws.readyState === 3) clearInterval(closing);
			}, 50);
			ws.on("open", () => {
				this.attempts = 0;
				this.connectedAt.push(Date.now());
				resolve(true);
			});
			ws.on("message", (data, isBinary) => this.onMessage(data.toString()));
			ws.on("close", (code) => {
				this.closes.push({ code, at: Date.now() });
				if (!this.stopped && this.opts.reconnect) this.backoff();
			});
			ws.on("error", () => {
				resolve(false);
			});
		});
	}
	backoff() {
		const base = this.opts.baseMs ?? 100,
			cap = this.opts.capMs ?? 3000;
		const delay =
			Math.min(cap, base * 2 ** this.attempts) * (0.5 + Math.random() / 2);
		this.attempts++;
		setTimeout(async () => {
			if (!this.stopped) {
				const ok = await this.connect();
				if (!ok && !this.stopped) this.backoff();
			}
		}, delay);
	}
	verify(envelope) {
		const good =
			createHmac("sha256", "spike-edge-secret")
				.update(envelope.payload)
				.digest("hex") === envelope.sig;
		const p = JSON.parse(envelope.payload);
		return good && p.exp > Date.now() ? p : null;
	}
	onMessage(text) {
		if (text === "pong") return;
		const f = JSON.parse(text);
		if (f.t === "credit") {
			const c = this.credits.get(f.reqId);
			if (c) c.give();
			return;
		}
		if (f.t === "cancel") {
			const c = this.credits.get(f.reqId);
			if (c) c.cancelled = true;
			return;
		}
		if (f.t === "req") {
			const env = this.verify(f.envelope);
			if (!env)
				return this.ws.send(
					JSON.stringify({ t: "err", reqId: f.reqId, code: "bad-envelope" }),
				);
			void this.serve(f, JSON.parse(env.body));
		}
	}
	async serve(f, body) {
		// window-based sender: at most `window` unacked chunks
		let avail = f.window;
		let waiter = null;
		const c = {
			cancelled: false,
			sent: 0,
			give: () => {
				avail++;
				waiter?.();
			},
		};
		this.credits.set(f.reqId, c);
		const send = (o) => this.ws.send(JSON.stringify({ reqId: f.reqId, ...o }));
		const chunk = "x".repeat(body.chunkBytes ?? 65536);
		for (let i = 0; i < (body.chunks ?? 1) && !c.cancelled; i++) {
			while (avail <= 0 && !c.cancelled) await new Promise((r) => (waiter = r));
			avail--;
			if (body.chunkDelayMs) await sleep(body.chunkDelayMs);
			if (body.dieAfter === i) {
				this.ws.terminate();
				return;
			}
			send({ t: "chunk", data: chunk });
			c.sent++;
		}
		if (!c.cancelled) send({ t: "end" });
		this.sentTotal = (this.sentTotal ?? 0) + c.sent;
		this.lastServed = c;
	}
	stop() {
		this.stopped = true;
		try {
			this.ws?.terminate();
		} catch {}
	}
}

async function read(
	id,
	body,
	{ mode = "credit", slowMs = 0, take = Infinity } = {},
) {
	const t0 = performance.now();
	const res = await fetch(`${BASE}/read/${id}?mode=${mode}`, {
		method: "POST",
		body: JSON.stringify(body),
	});
	if (!res.ok)
		return {
			status: res.status,
			ms: performance.now() - t0,
			body: await res.text(),
		};
	const reader = res.body.getReader();
	let bytes = 0,
		first = null,
		n = 0,
		error = null;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (first === null) first = performance.now() - t0;
			bytes += value.length;
			n++;
			if (slowMs) await sleep(slowMs);
			if (n >= take) {
				await reader.cancel();
				break;
			}
		}
	} catch (e) {
		error = String(e.message ?? e);
	}
	return {
		status: 200,
		bytes,
		reads: n,
		firstByteMs: first,
		totalMs: performance.now() - t0,
		error,
	};
}
const stats = async (id) => (await fetch(`${BASE}/stats/${id}`)).json();

// ---- scenarios ---------------------------------------------------------------------
const scenarios = {
	async relay() {
		const d = new Device("relay", null);
		await d.connect();
		const r1 = await read("relay", { chunks: 1, chunkBytes: 1000 });
		const r = await read("relay", { chunks: 200, chunkBytes: 65536 });
		const offline = await read("nobody", { chunks: 1 });
		const small = [];
		for (let i = 0; i < 30; i++)
			small.push(
				(await read("relay", { chunks: 1, chunkBytes: 2000 })).totalMs,
			);
		small.sort((a, b) => a - b);
		out.relay = {
			firstRequestMs: r1.totalMs,
			streamed12_8MB: {
				bytes: r.bytes,
				firstByteMs: r.firstByteMs,
				totalMs: r.totalMs,
				MBps: +(r.bytes / 1048576 / (r.totalMs / 1000)).toFixed(1),
				error: r.error,
			},
			smallRequestMedianMs: small[15],
			smallRequestP95Ms: small[28],
			offlineAnswer: {
				status: offline.status,
				ms: offline.ms,
				body: offline.body,
			},
		};
		d.stop();
	},
	async sizes() {
		out.messageSizes = {};
		for (const mib of [1, 4, 16, 31, 33]) {
			const d = new Device("size" + mib, null);
			await d.connect();
			const res = await read("size" + mib, {
				chunks: 1,
				chunkBytes: mib * 1048576,
			});
			out.messageSizes[mib + " MiB device->hub->viewer"] = {
				status: res.status,
				bytes: res.bytes,
				error: res.error,
				deviceSocketCloses: d.closes.map((c) => c.code),
			};
			d.stop();
			await sleep(200);
		}
	},
	async hibernation() {
		const d = new Device("hib", null);
		await d.connect();
		const a = await stats("hib");
		await sleep(30000); // idle, no traffic
		const b = await stats("hib");
		const r = await read("hib", { chunks: 3, chunkBytes: 1000 });
		out.hibernation_idle = {
			genBefore: a.gen.slice(0, 8),
			genAfter: b.gen.slice(0, 8),
			woke: a.gen !== b.gen,
			socketsAfter: b.sockets,
			messagesHandledBefore: a.messagesHandled,
			messagesHandledAfter: b.messagesHandled,
			relayAfterWake: { status: r.status, bytes: r.bytes },
			deviceClosed: d.closes.length,
		};
		d.stop();
		// pings: the runtime answers; the class must not run
		const p = new Device("hibping", null);
		await p.connect();
		const s0 = await stats("hibping");
		const pongs = [];
		p.ws.on("message", (m) => {
			if (m.toString() === "pong") pongs.push(Date.now());
		});
		const sent = [];
		const iv = setInterval(() => {
			sent.push(Date.now());
			p.ws.send("ping");
		}, 5000);
		await sleep(32000);
		clearInterval(iv);
		const s1 = await stats("hibping");
		out.hibernation_pings = {
			pingsSent: sent.length,
			pongsReceived: pongs.length,
			handlerCallsDuringPings: s1.messagesHandled - s0.messagesHandled,
			genChanged: s0.gen !== s1.gen,
			lastAutoResponseAgeMs: s1.lastAutoResponseAgeMs,
			socketsAfter: s1.sockets,
		};
		p.stop();
	},
	async backpressure() {
		out.backpressure = {};
		for (const mode of ["credit", "nocredit"]) {
			const id = "bp-" + mode;
			const d = new Device(id, null);
			await d.connect();
			// 80 chunks of 256 KB (20 MB); the viewer takes one chunk every 150 ms and quits after 20
			const t0 = Date.now();
			const viewer = read(
				id,
				{ chunks: 80, chunkBytes: 262144 },
				{ mode, slowMs: 150, take: 20 },
			);
			await sleep(2500);
			const mid = await stats(id);
			const v = await viewer;
			await sleep(300);
			const end = await stats(id);
			out.backpressure[mode] = {
				viewerReadChunks: v.reads,
				deviceChunksSent: d.lastServed?.sent ?? "still sending",
				maxQueuedChunksInHub: end.maxQueuedChunks,
				maxQueuedMBInHub: +(end.maxQueuedBytes / 1048576).toFixed(1),
				inflightAfterViewerLeft: end.inflight,
				note:
					mode === "credit"
						? "window of 4: sender stalls when the viewer stalls"
						: "no window: sender blasts, hub queues",
			};
			d.stop();
		}
	},
	async reconnect() {
		const d = new Device("rc", null, {
			reconnect: true,
			baseMs: 100,
			capMs: 1500,
		});
		await d.connect();
		const t = {};
		// (a) hub closes the socket (deploy/restart of the DO)
		let t0 = Date.now();
		const n0 = d.connectedAt.length;
		await fetch(`${BASE}/admin/rc/drop`);
		while (d.connectedAt.length === n0 && Date.now() - t0 < 10000)
			await sleep(20);
		t.hubClosed = {
			reconnectedAfterMs: Date.now() - t0,
			closeCodes: d.closes.map((c) => c.code),
		};
		// (b) abrupt client loss (laptop sleep / wifi drop: no close frame)
		t0 = Date.now();
		const n1 = d.connectedAt.length;
		d.ws.terminate();
		while (d.connectedAt.length === n1 && Date.now() - t0 < 10000)
			await sleep(20);
		const s = await stats("rc");
		t.clientAbrupt = {
			reconnectedAfterMs: Date.now() - t0,
			hubSocketsAfter: s.sockets,
			hubClosesSeen: s.closes,
		};
		// (c) a second connection for the same device replaces the first
		const d2 = new Device("rc", null);
		const closesBefore = d.closes.length;
		await d2.connect();
		await sleep(300);
		t.replacement = {
			oldSocketClosedWith: d.closes.slice(closesBefore).map((c) => c.code),
			hubSockets: (await stats("rc")).sockets,
		};
		d.stop();
		d2.stop();
		// (d) wrangler process restart: device backs off until the Worker is back
		const d3 = new Device("rc2", null, {
			reconnect: true,
			baseMs: 100,
			capMs: 2000,
		});
		await d3.connect();
		const n3 = d3.connectedAt.length;
		t0 = Date.now();
		await stopWrangler();
		const downAt = Date.now() - t0;
		await startWrangler();
		const upAt = Date.now() - t0;
		while (d3.connectedAt.length === n3 && Date.now() - t0 < 30000)
			await sleep(50);
		t.workerRestart = {
			workerDownMs: downAt,
			workerBackMs: upAt,
			deviceReconnectedAfterMs: Date.now() - t0,
			attemptsWhileDown: "backoff 0.1s..2s with jitter",
			closeCodes: d3.closes.map((c) => c.code),
		};
		d3.stop();
		out.reconnect = t;
	},
	async cutMidStream() {
		const d = new Device("cut", null);
		await d.connect();
		const r = await read("cut", {
			chunks: 50,
			chunkBytes: 65536,
			dieAfter: 10,
		});
		out.deviceVanishesMidStream = {
			viewerBytes: r.bytes,
			viewerError: r.error,
			ms: r.totalMs,
		};
		d.stop();
	},
	async many() {
		// 200 idle devices connected at once, then 40 concurrent reads across them
		const ds = [];
		const t0 = performance.now();
		for (let i = 0; i < 200; i++) {
			const d = new Device("m" + i, null);
			ds.push(d);
		}
		await Promise.all(ds.map((d) => d.connect()));
		const connectMs = performance.now() - t0;
		const rs = await Promise.all(
			Array.from({ length: 40 }, (_, i) =>
				read("m" + i * 5, { chunks: 20, chunkBytes: 32768 }),
			),
		);
		out.many = {
			devices: 200,
			connectAllMs: Math.round(connectMs),
			concurrentReads: 40,
			okReads: rs.filter(
				(r) => r.status === 200 && !r.error && r.bytes === 20 * 32768,
			).length,
		};
		ds.forEach((d) => d.stop());
	},
};

try {
	await startWrangler();
	for (const name of Object.keys(scenarios))
		if (want(name)) {
			try {
				await scenarios[name]();
			} catch (e) {
				out[name + "_error"] = String(e.stack ?? e);
			}
		}
} catch (e) {
	out.fatal = String(e.stack ?? e);
} finally {
	await stopWrangler();
	console.log(JSON.stringify(out, null, 2));
	process.exit(0);
}
