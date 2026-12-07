#!/usr/bin/env node
// Acceptance and benchmark driver for a workspace host that runs Firecracker microVMs. It drives the host
// agent over HTTP exactly like the edge does (src/server/adapters/ec2-workspace/client.ts: every request
// signed with the edge's Ed25519 key, the same routes), so what it measures is what a chat would get.
//
//   node infra/workspace-host/image/acceptance.mjs --inproc                       (on the host, agent stopped)
//   HOST_URL=https://host.example HOST_SIGNING_KEY=<base64 pkcs8> node ... acceptance.mjs
//
// One JSON line per phase goes to stdout; a human summary table goes to stderr; the exit code is non-zero when
// any assertion failed. Nothing printed contains the signing key or a token. Phases:
//   1 health   2 sizes   3 exec latency   4 terminal   5 checkout   6 fork and template   7 network
//   8 real work vs native   9 density   10 pause/unpause and stop/start   11 cleanup (always last, unless --keep)
import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { execFile } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { availableParallelism, networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WebSocket } from "ws";
import { parseWorkloadOutput } from "./acceptance-workload.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKLOAD_PATH = join(HERE, "acceptance-workload.mjs");
const EXPIRY_HEADER = "x-ytimesy-delivery-expires";
const NONCE_HEADER = "x-ytimesy-runner-nonce";
const ED25519_HEADER = "x-ytimesy-runner-signature-ed25519";
const SIGNED_FOR_MS = 5 * 60_000;
const MIB = 1024 * 1024;

/** The machine sizes of src/domain/machine-size.ts (acceptance.test.mjs keeps this table in step with it). */
export const SIZES = [
	{ name: "small", cpu: 2, memoryMiB: 4096, diskMiB: 16384 },
	{ name: "medium", cpu: 4, memoryMiB: 8192, diskMiB: 16384 },
	{ name: "large", cpu: 4, memoryMiB: 16384, diskMiB: 16384 },
	{ name: "ultra", cpu: 8, memoryMiB: 16384, diskMiB: 65536 },
];
export const PHASE_NAMES = { 1: "health", 2: "sizes", 3: "exec latency", 4: "terminal", 5: "checkout", 6: "fork and template", 7: "network", 8: "real work vs native", 9: "density", 10: "pause, resume, stop, start", 11: "cleanup" };

export const DEFAULTS = {
	expectRuntime: "firecracker",
	execCount: 200,
	concurrency: 50,
	vms: 16,
	densitySize: "small",
	benchSize: "ultra",
	maxExecP95Ms: 400,
	maxConcurrentMs: 20_000,
	terminalTimeoutMs: 20_000,
	maxForkSeconds: 10,
	maxRatio: 1.25,
	minHostFreeMiB: 512,
	checkoutUrl: "https://github.com/octocat/Hello-World.git",
	checkoutRef: "master",
	agentPorts: [22, 8443, 8787],
	workloadSteps: ["gen", "tsc_fetch", "tsc", "npm", "random_write", "gzip", "cpu", "mem"],
	densitySteps: ["gen", "random_write", "gzip", "cpu", "mem"],
	nativeDir: "/var/tmp/ytimesy-acceptance",
	prefix: "acc",
};

// ---------------------------------------------------------------------------------------------------------------
// The host agent's HTTP API, signed as the edge signs it.

export class HostError extends Error {
	constructor(operation, status, message) {
		super(`${operation}: ${status ?? "no answer"}: ${message}`);
		this.operation = operation;
		this.status = status;
	}
}

const base64url = (bytes) => Buffer.from(bytes).toString("base64url");

/** The headers that authorize one request (claude-runner-box.ts runnerRequestHeaders): expiry, nonce, Ed25519 signature. */
export function signedHeaders({ signingKey, method, target, body, now = Date.now() }) {
	const expires = String(now + SIGNED_FOR_MS);
	const nonce = randomBytes(16).toString("hex");
	const material = `${method}\n${target}\n${expires}\n${createHash("sha256").update(body).digest("hex")}\n${nonce}`;
	const key = createPrivateKey({ key: Buffer.from(signingKey.trim(), "base64"), format: "der", type: "pkcs8" });
	return { [EXPIRY_HEADER]: expires, [NONCE_HEADER]: nonce, [ED25519_HEADER]: base64url(sign(null, Buffer.from(material), key)) };
}

export function createHostClient({ url, signingKey, fetcher = fetch, now = Date.now }) {
	const base = url.endsWith("/") ? url : `${url}/`;
	async function call(operation, method, path, input, timeoutMs = 600_000) {
		const target = new URL(path.replace(/^\//, ""), base);
		const body = method === "POST" ? JSON.stringify(input ?? {}) : "";
		const headers = signedHeaders({ signingKey, method, target: `${target.pathname}${target.search}`, body, now: now() });
		let response;
		try {
			response = await fetcher(target, { method, redirect: "manual", signal: AbortSignal.timeout(timeoutMs), headers: { ...headers, ...(method === "POST" ? { "content-type": "application/json" } : {}) }, ...(method === "POST" ? { body } : {}) });
		} catch (error) {
			throw new HostError(operation, null, String(error?.message ?? error));
		}
		const text = await response.text();
		let value = null;
		try {
			value = text ? JSON.parse(text) : null;
		} catch {
			value = null;
		}
		if (!response.ok) throw new HostError(operation, response.status, String(value?.error ?? text.slice(0, 300)));
		return value;
	}
	const path = (id, suffix = "") => `v1/workspaces/${encodeURIComponent(id)}${suffix}`;
	return {
		url: base,
		health: () => call("health", "GET", "health"),
		create: (spec) => call("create", "POST", "v1/workspaces", spec),
		describe: (id) => call("describe", "GET", path(id)),
		remove: (id) => call("remove", "DELETE", path(id)),
		exec: (id, request) => call("exec", "POST", path(id, "/exec"), request, (request.timeoutMs ?? 120_000) + 30_000),
		read: (id, file) => call("read", "POST", path(id, "/read"), { path: file }),
		write: (id, file, bytes) => call("write", "POST", path(id, "/write"), { path: file, base64: Buffer.from(bytes).toString("base64") }),
		pause: (id) => call("pause", "POST", path(id, "/pause")),
		resume: (id) => call("resume", "POST", path(id, "/resume")),
		fork: (id, newId) => call("fork", "POST", path(id, "/fork"), { newId }),
		snapshot: (id, name) => call("snapshot", "POST", path(id, "/snapshot"), { name }),
		templates: () => call("templates", "GET", "v1/templates"),
		removeTemplate: (name) => call("removeTemplate", "DELETE", `v1/templates/${encodeURIComponent(name)}`),
		/** A terminal over the signed PTY WebSocket: send text, resize, wait for output, close. */
		openTerminal(id, { cols = 80, rows = 24, command, cwd } = {}) {
			const query = new URLSearchParams({ cols: String(cols), rows: String(rows), ...(cwd ? { cwd } : {}), ...(command ? { command } : {}) });
			const target = new URL(`${path(id, "/pty")}?${query}`, base);
			const headers = signedHeaders({ signingKey, method: "GET", target: `${target.pathname}${target.search}`, body: "", now: now() });
			const socket = new WebSocket(target.href.replace(/^http/i, "ws"), { headers });
			let output = "";
			let exit = null;
			const waiters = new Set();
			const settle = () => {
				for (const waiter of [...waiters]) if (waiter.test()) waiter.done();
			};
			const opened = new Promise((resolve, reject) => {
				socket.once("open", resolve);
				socket.once("error", (error) => reject(new HostError("terminal", null, String(error?.message ?? error))));
				socket.once("unexpected-response", (_request, answer) => reject(new HostError("terminal", answer.statusCode, "the upgrade was refused")));
			});
			socket.on("message", (data, binary) => {
				if (binary) output += Buffer.from(data).toString("utf8");
				else {
					try {
						const message = JSON.parse(Buffer.from(data).toString("utf8"));
						if (message?.type === "exit") exit = message.code ?? null;
					} catch {
						output += Buffer.from(data).toString("utf8");
					}
				}
				settle();
			});
			socket.on("close", () => {
				if (exit === null) exit = undefined;
				settle();
			});
			return {
				opened,
				send: (text) => socket.send(text),
				resize: (colsNew, rowsNew) => socket.send(JSON.stringify({ type: "resize", cols: colsNew, rows: rowsNew })),
				output: () => output,
				exitCode: () => exit,
				waitFor: (pattern, timeoutMs = 20_000) =>
					new Promise((resolve, reject) => {
						const waiter = {
							test: () => (typeof pattern === "function" ? pattern(output, exit) : pattern.test(output)),
							done: () => {
								clearTimeout(timer);
								waiters.delete(waiter);
								resolve(output);
							},
						};
						const timer = setTimeout(() => {
							waiters.delete(waiter);
							reject(new Error(`terminal output never matched ${pattern} (got ${JSON.stringify(output.slice(-200))})`));
						}, timeoutMs);
						if (waiter.test()) return waiter.done();
						waiters.add(waiter);
					}),
				close: () => socket.close(),
			};
		},
	};
}

// ---------------------------------------------------------------------------------------------------------------
// What only the host itself can tell (native runs, memory, firecracker processes, CPU): the real probe reads
// /proc and runs commands; tests pass a fake.

const execFileText = (file, args, options = {}) =>
	new Promise((resolve) => {
		const started = performance.now();
		execFile(file, args, { maxBuffer: 64 * MIB, ...options }, (error, stdout, stderr) =>
			resolve({ stdout: String(stdout), stderr: String(stderr), exitCode: error ? (typeof error.code === "number" ? error.code : 1) : 0, seconds: (performance.now() - started) / 1000 }),
		);
	});

export function createLocalProbe({ readProc = (path) => readFileSync(path, "utf8"), listProc = () => readdirSync("/proc"), exec = execFileText, interfaces = networkInterfaces } = {}) {
	const cpuTimes = () => {
		const fields = readProc("/proc/stat").split("\n")[0].trim().split(/\s+/).slice(1).map(Number);
		const idle = (fields[3] ?? 0) + (fields[4] ?? 0);
		return { busy: fields.reduce((sum, value) => sum + value, 0) - idle, total: fields.reduce((sum, value) => sum + value, 0) };
	};
	let last = cpuTimes();
	const meminfo = (name) => Number(new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(readProc("/proc/meminfo"))?.[1] ?? 0) / 1024;
	return {
		cpus: () => availableParallelism(),
		privateIp() {
			for (const list of Object.values(interfaces()))
				for (const address of list ?? []) if (address.family === "IPv4" && !address.internal && !address.address.startsWith("10.200.") && !address.address.startsWith("172.30.")) return address.address;
			return null;
		},
		/** {availableMiB, totalMiB, firecrackers, rssTotalMiB, rssAvgMiB, cpuBusyPercent} since the last call. */
		sample() {
			let count = 0;
			let rss = 0;
			for (const pid of listProc().filter((name) => /^\d+$/.test(name))) {
				try {
					if (!readProc(`/proc/${pid}/cmdline`).split("\0")[0].endsWith("firecracker")) continue;
					count += 1;
					rss += Number(/^VmRSS:\s+(\d+) kB/m.exec(readProc(`/proc/${pid}/status`))?.[1] ?? 0) / 1024;
				} catch {
					// gone
				}
			}
			const now = cpuTimes();
			const busy = now.total > last.total ? ((now.busy - last.busy) / (now.total - last.total)) * 100 : 0;
			last = now;
			return { availableMiB: Math.round(meminfo("MemAvailable")), totalMiB: Math.round(meminfo("MemTotal")), firecrackers: count, rssTotalMiB: Math.round(rss), rssAvgMiB: count ? Math.round(rss / count) : 0, cpuBusyPercent: Math.round(busy) };
		},
		/** The workload natively, on at most `cpus` cores (taskset when available). */
		async runNative({ script, args, cpus, timeoutMs }) {
			const pinned = cpus && cpus < availableParallelism() && (await exec("which", ["taskset"])).exitCode === 0;
			const command = pinned ? ["taskset", ["-c", `0-${cpus - 1}`, "node", script, ...args]] : ["node", [script, ...args]];
			return exec(command[0], command[1], { timeout: timeoutMs });
		},
	};
}

// ---------------------------------------------------------------------------------------------------------------
// Small helpers.

export function stats(values) {
	const sorted = [...values].sort((a, b) => a - b);
	const at = (fraction) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1))];
	const round = (value) => Number(value.toFixed(1));
	if (!sorted.length) return { n: 0 };
	return { n: sorted.length, min: round(sorted[0]), p50: round(at(0.5)), p95: round(at(0.95)), p99: round(at(0.99)), max: round(sorted.at(-1)), mean: round(sorted.reduce((sum, value) => sum + value, 0) / sorted.length) };
}

async function pool(items, limit, work) {
	const results = new Array(items.length);
	let next = 0;
	await Promise.all(
		Array.from({ length: Math.min(limit, items.length) }, async () => {
			while (next < items.length) {
				const index = next++;
				results[index] = await work(items[index], index);
			}
		}),
	);
	return results;
}

const keyValues = (text) => Object.fromEntries([...text.matchAll(/^([a-zA-Z_]+)=(.*)$/gm)].map((match) => [match[1], match[2].trim()]));
const check = (name, ok, detail) => ({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
const quote = (text) => `'${String(text).replaceAll("'", `'\\''`)}'`;
const ms = (started) => Math.round(performance.now() - started);

// ---------------------------------------------------------------------------------------------------------------
// Phases. Each takes the context and returns {checks, data, headline} or {skipped}. Every command it runs inside a
// VM starts with a "# acc:<tag>" comment (ignored by bash; it names the command for the offline fake guest).

const sh = async (ctx, id, command, { timeoutMs = 120_000, env } = {}) => {
	const started = performance.now();
	const result = await ctx.client.exec(id, { command, timeoutMs, ...(env ? { env } : {}) });
	return { ...result, ms: ms(started) };
};

async function ensureVm(ctx, name, size) {
	const existing = ctx.vms.get(name);
	if (existing) return existing;
	const id = `${ctx.opts.prefix}-${ctx.run}-${name}`;
	const spec = typeof size === "string" ? SIZES.find((entry) => entry.name === size) : size;
	const started = performance.now();
	ctx.created.add(id);
	await ctx.client.create({ id, cpu: spec.cpu, memoryMiB: spec.memoryMiB, diskMiB: spec.diskMiB });
	const vm = { id, size: spec, createMs: ms(started) };
	ctx.vms.set(name, vm);
	return vm;
}

async function phaseHealth(ctx) {
	const health = await ctx.client.health();
	ctx.baseline = { workspaces: health.workspaces ?? 0, stopped: health.stopped ?? 0 };
	return {
		checks: [check("agent answers", health.ok === true), check(`runtime is ${ctx.opts.expectRuntime}`, health.runtime === ctx.opts.expectRuntime, health.runtime), check("a free slot", health.freeSlots >= 1, health.freeSlots)],
		data: { version: health.version, runtime: health.runtime, capacity: health.capacity, freeSlots: health.freeSlots, workspaces: health.workspaces, stopped: health.stopped, memoryAvailableMiB: health.memoryAvailableMiB, templates: health.templates },
		headline: `${health.runtime}, ${health.freeSlots} free of ${health.capacity}`,
	};
}

const SIZE_SCRIPT = `# acc:size
echo "nproc=$(nproc)"
echo "memMiB=$(free -m | awk '/^Mem:/ {print $2}')"
echo "diskMiB=$(df -Pm /workspace | awk 'NR==2 {print $2}')"
echo "user=$(id -un)"
echo '--- free -m'; free -m
echo '--- df -h /workspace'; df -h /workspace`;

async function phaseSizes(ctx) {
	const checks = [];
	const rows = [];
	for (const size of SIZES) {
		const started = performance.now();
		const vm = await ensureVm(ctx, size.name, size);
		const first = await sh(ctx, vm.id, SIZE_SCRIPT);
		const seen = keyValues(first.stdout);
		const row = { size: size.name, createMs: vm.createMs, firstExecMs: first.ms, createToFirstExecMs: ms(started), nproc: Number(seen.nproc), memMiB: Number(seen.memMiB), diskMiB: Number(seen.diskMiB) };
		rows.push(row);
		checks.push(
			check(`${size.name}: exec works`, first.exitCode === 0, first.stderr.slice(0, 200)),
			check(`${size.name}: ${size.cpu} vCPU`, row.nproc === size.cpu, row.nproc),
			check(`${size.name}: RAM within 80-100% of ${size.memoryMiB} MiB`, row.memMiB >= size.memoryMiB * 0.8 && row.memMiB <= size.memoryMiB, row.memMiB),
			check(`${size.name}: disk within 90-100% of ${size.diskMiB} MiB`, row.diskMiB >= size.diskMiB * 0.9 && row.diskMiB <= size.diskMiB, row.diskMiB),
			check(`${size.name}: runs as agent`, seen.user === "agent", seen.user),
		);
	}
	return { checks, data: { sizes: rows }, headline: rows.map((row) => `${row.size} ${(row.createToFirstExecMs / 1000).toFixed(1)}s`).join(", ") };
}

async function phaseExecLatency(ctx) {
	const vm = await ensureVm(ctx, "medium", "medium");
	await sh(ctx, vm.id, "true");
	const sequential = [];
	let failures = 0;
	for (let index = 0; index < ctx.opts.execCount; index += 1) {
		const result = await sh(ctx, vm.id, "true");
		sequential.push(result.ms);
		if (result.exitCode !== 0) failures += 1;
	}
	const started = performance.now();
	const concurrent = await Promise.all(Array.from({ length: ctx.opts.concurrency }, () => sh(ctx, vm.id, "true")));
	const concurrentWall = ms(started);
	const seq = stats(sequential);
	const con = stats(concurrent.map((result) => result.ms));
	const concurrentFailures = concurrent.filter((result) => result.exitCode !== 0).length;
	return {
		checks: [
			check(`${ctx.opts.execCount} sequential execs all exit 0`, failures === 0, failures),
			check(`sequential p95 <= ${ctx.opts.maxExecP95Ms} ms`, seq.p95 <= ctx.opts.maxExecP95Ms, seq.p95),
			check(`${ctx.opts.concurrency} concurrent execs all exit 0`, concurrentFailures === 0, concurrentFailures),
			check(`concurrent batch done within ${ctx.opts.maxConcurrentMs} ms`, concurrentWall <= ctx.opts.maxConcurrentMs, concurrentWall),
		],
		data: { sequentialMs: seq, concurrentMs: con, concurrentWallMs: concurrentWall },
		headline: `seq p50/p95/p99 ${seq.p50}/${seq.p95}/${seq.p99} ms; ${ctx.opts.concurrency} at once ${concurrentWall} ms`,
	};
}

async function phaseTerminal(ctx) {
	const vm = await ensureVm(ctx, "medium", "medium");
	const started = performance.now();
	const terminal = ctx.client.openTerminal(vm.id, { cols: 80, rows: 24 });
	const checks = [];
	const data = {};
	try {
		await terminal.opened;
		data.openMs = ms(started);
		terminal.send("echo PTY_$((6*7))\n");
		await terminal.waitFor(/PTY_42/, ctx.opts.terminalTimeoutMs);
		checks.push(check("a command's output comes back", true));
		terminal.resize(120, 40);
		await new Promise((resolve) => setTimeout(resolve, 300));
		terminal.send("stty size\n");
		await terminal.waitFor(/40 120/, ctx.opts.terminalTimeoutMs);
		checks.push(check("a resize reaches the shell (stty size 40 120)", true));
		terminal.send("exit\n");
		await terminal.waitFor((_output, exit) => exit !== null, ctx.opts.terminalTimeoutMs);
		data.exitCode = terminal.exitCode();
		checks.push(check("the shell exits cleanly", terminal.exitCode() === 0, terminal.exitCode()));
	} catch (error) {
		checks.push(check("terminal flow", false, String(error?.message ?? error)));
	} finally {
		terminal.close();
	}
	return { checks, data, headline: `open ${data.openMs ?? "?"} ms` };
}

const AUTH_FAILURE = /authentication|401|403|could not read (username|password)|repository not found|terminal prompts disabled/i;

async function phaseCheckout(ctx) {
	const id = `${ctx.opts.prefix}-${ctx.run}-checkout`;
	const small = SIZES[0];
	const token = ctx.opts.checkoutToken;
	const started = performance.now();
	ctx.created.add(id);
	try {
		await ctx.client.create({ id, cpu: small.cpu, memoryMiB: small.memoryMiB, diskMiB: small.diskMiB, checkout: { url: ctx.opts.checkoutUrl, ref: ctx.opts.checkoutRef, ...(token ? { token } : {}) } });
	} catch (error) {
		if (!token && AUTH_FAILURE.test(String(error?.message))) return { skipped: `the checkout needs a token: set CHECKOUT_TOKEN for ${ctx.opts.checkoutUrl}` };
		throw error;
	}
	const createMs = ms(started);
	const result = await sh(ctx, id, `# acc:checkout
git -C /workspace rev-parse --is-inside-work-tree && echo "head=$(git -C /workspace rev-parse HEAD)" && echo "files=$(git -C /workspace ls-files | wc -l)"`);
	const seen = keyValues(result.stdout);
	return {
		checks: [check("the repository is checked out", result.exitCode === 0 && /^[0-9a-f]{40}$/.test(seen.head ?? ""), seen.head), check("it has files", Number(seen.files) > 0, seen.files)],
		data: { createWithCheckoutMs: createMs, files: Number(seen.files) },
		headline: `create + checkout ${(createMs / 1000).toFixed(1)}s`,
	};
}

async function phaseForkAndTemplate(ctx) {
	const medium = SIZES[1];
	const source = await ensureVm(ctx, "fork-source", medium);
	const writeBig = await sh(ctx, source.id, `# acc:bigfile
set -e
head -c 1073741824 /dev/urandom > /workspace/acc-big.bin
sync
sha256sum /workspace/acc-big.bin | awk '{print "sha=" $1}'`, { timeoutMs: 600_000 });
	const sha = keyValues(writeBig.stdout).sha;
	const shaOf = async (id) => keyValues((await sh(ctx, id, `# acc:sha\nsha256sum /workspace/acc-big.bin | awk '{print "sha=" $1}'`, { timeoutMs: 300_000 })).stdout).sha;
	const forkId = `${ctx.opts.prefix}-${ctx.run}-forked`;
	ctx.created.add(forkId);
	let started = performance.now();
	await ctx.client.fork(source.id, forkId);
	const forkMs = ms(started);
	const forkSha = await shaOf(forkId);
	const sourceShaAfter = await shaOf(source.id);
	const name = `${ctx.opts.prefix}-${ctx.run}-tmpl`;
	started = performance.now();
	const snapshot = await ctx.client.snapshot(source.id, name);
	ctx.templatesMade.add(name);
	const snapshotMs = ms(started);
	const listed = await ctx.client.templates();
	const fromId = `${ctx.opts.prefix}-${ctx.run}-fromtmpl`;
	ctx.created.add(fromId);
	started = performance.now();
	await ctx.client.create({ id: fromId, cpu: medium.cpu, memoryMiB: medium.memoryMiB, diskMiB: medium.diskMiB, image: snapshot.image });
	const first = await sh(ctx, fromId, "true");
	const fromTemplateMs = ms(started);
	const templateSha = await shaOf(fromId);
	return {
		checks: [
			check("1 GiB written", Boolean(sha) && writeBig.exitCode === 0, writeBig.stderr.slice(0, 200)),
			check("the fork has the file, byte for byte", forkSha === sha, forkSha),
			check("the source is intact after the fork", sourceShaAfter === sha, sourceShaAfter),
			check(`the fork took <= ${ctx.opts.maxForkSeconds} s`, forkMs <= ctx.opts.maxForkSeconds * 1000, forkMs),
			check("the template is listed", (listed ?? []).some((template) => template.name === name)),
			check("a machine created from the template has the file", templateSha === sha && first.exitCode === 0, templateSha),
		],
		data: { forkMs, snapshotMs, createFromTemplateToFirstExecMs: fromTemplateMs, bytes: 1073741824 },
		headline: `fork ${(forkMs / 1000).toFixed(1)}s, template ${(snapshotMs / 1000).toFixed(1)}s, from template ${(fromTemplateMs / 1000).toFixed(1)}s`,
	};
}

const tcpCheck = (host, port) => `# acc:tcp ${host} ${port}
if timeout 4 bash -c 'exec 3<>/dev/tcp/"$0"/"$1"' ${host} ${port} 2>/dev/null; then echo OPEN; else echo CLOSED; fi`;

const NET_INFO = `# acc:netinfo
ip=$(ip -4 -o addr show scope global 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -1)
[ -n "$ip" ] || ip=$(hostname -I | awk '{print $1}')
gw=$(ip -4 route show default 2>/dev/null | awk '{print $3}' | head -1)
echo "ip=$ip"; echo "gw=$gw"`;

const LISTEN = `# acc:listen
setsid nohup node -e "require('net').createServer((c)=>c.end('hi')).listen(8080,'0.0.0.0')" >/dev/null 2>&1 &
sleep 1; echo started`;

async function phaseNetwork(ctx) {
	const small = SIZES[0];
	const a = await ensureVm(ctx, "neta", small);
	const b = await ensureVm(ctx, "netb", small);
	const infoA = keyValues((await sh(ctx, a.id, NET_INFO)).stdout);
	const infoB = keyValues((await sh(ctx, b.id, NET_INFO)).stdout);
	await sh(ctx, b.id, LISTEN);
	const open = async (id, host, port) => /OPEN/.test((await sh(ctx, id, tcpCheck(host, port))).stdout);
	const checks = [];
	const egress = await sh(ctx, a.id, `# acc:egress\ncurl -fsS --max-time 15 -o /dev/null -w 'http=%{http_code}' https://example.com`);
	checks.push(check("egress works (https://example.com answers 200)", egress.exitCode === 0 && /http=200/.test(egress.stdout), egress.stderr.slice(0, 120)));
	checks.push(check("the guests have addresses", /^\d+\.\d+\.\d+\.\d+$/.test(infoA.ip ?? "") && /^\d+\.\d+\.\d+\.\d+$/.test(infoB.ip ?? "") && infoA.ip !== infoB.ip, `${infoA.ip} ${infoB.ip}`));
	checks.push(check("positive control: B reaches its own listener", await open(b.id, "127.0.0.1", 8080)));
	checks.push(check("A cannot reach B's listener (no VM to VM)", !(await open(a.id, infoB.ip, 8080)), infoB.ip));
	const metadata = await sh(ctx, a.id, `# acc:metadata\ncurl -sS --max-time 4 -o /dev/null -w 'http=%{http_code}' http://169.254.169.254/latest/meta-data/ || true`);
	checks.push(check("A cannot reach the instance metadata address", !/http=[1-5]\d\d/.test(metadata.stdout), metadata.stdout.slice(0, 40)));
	const targets = [[infoA.gw, "the host's address for this VM (gateway)"]];
	const hostIp = ctx.probe?.privateIp?.() ?? ctx.opts.hostPrivateIp;
	if (hostIp) targets.push([hostIp, "the host's private address"]);
	for (const [ip, label] of targets) {
		if (!ip) continue;
		for (const port of ctx.opts.agentPorts) checks.push(check(`A cannot reach ${label} on port ${port}`, !(await open(a.id, ip, port)), `${ip}:${port}`));
	}
	return { checks, data: { guestA: infoA.ip, guestB: infoB.ip, gateway: infoA.gw, hostPrivateIpChecked: Boolean(hostIp), egressMs: egress.ms }, headline: `egress ${egress.ms} ms, ${checks.filter((item) => item.ok).length}/${checks.length} checks` };
}

const writeWorkload = async (ctx, id, path) => ctx.client.write(id, path, readFileSync(WORKLOAD_PATH));

const workloadArgs = (steps, cpus, dir, extra = []) => ["--dir", dir, "--cpus", String(cpus), "--steps", steps.join(","), ...extra, "--json"];

const round2 = (value) => Number(value.toFixed(2));
/** The best (smallest) value of each step over some workload results. */
const bestSteps = (results) => Object.fromEntries(Object.keys(results[0].steps).map((step) => [step, Math.min(...results.map((result) => result.steps[step]))]));

async function phaseRealWork(ctx) {
	const spec = SIZES.find((size) => size.name === ctx.opts.benchSize) ?? SIZES.at(-1);
	const vm = await ensureVm(ctx, spec.name, spec);
	await writeWorkload(ctx, vm.id, "/workspace/acceptance-workload.mjs");
	const steps = ctx.opts.workloadSteps;
	const repeat = Math.max(1, Math.floor(ctx.opts.benchRepeat ?? 1));
	const runInVm = async () => {
		const done = await sh(ctx, vm.id, `# acc:workload\nnode /workspace/acceptance-workload.mjs ${workloadArgs(steps, spec.cpu, "/workspace/acc-wl").join(" ")}`, { timeoutMs: 900_000 });
		return { done, result: parseWorkloadOutput(done.stdout) };
	};
	const first = await runInVm();
	const vmResult = first.result;
	const checks = [check("the workload finished in the VM", first.done.exitCode === 0 && Boolean(vmResult), first.done.stderr.slice(-200))];
	const data = { size: spec.name, vm: vmResult };
	if (!ctx.probe?.runNative || ctx.opts.noNative) {
		checks.push(check("native comparison", true, "skipped: no host probe (run on the host with --inproc, or pass --no-native knowingly)"));
		return { checks, data, headline: vmResult ? `VM ${vmResult.total}s (no native run)` : "VM run failed" };
	}
	const runNative = () => ctx.probe.runNative({ script: WORKLOAD_PATH, args: workloadArgs(steps, spec.cpu, join(ctx.opts.nativeDir, "wl")), cpus: spec.cpu, timeoutMs: 900_000 });
	const native = await runNative();
	const nativeResult = parseWorkloadOutput(native.stdout);
	checks.push(check("the workload finished natively", native.exitCode === 0 && Boolean(nativeResult), String(native.stderr).slice(-200)));
	let ratio = null;
	if (vmResult && nativeResult) {
		const ratios = Object.fromEntries(Object.keys(vmResult.steps).map((step) => [step, nativeResult.steps[step] ? round2(vmResult.steps[step] / nativeResult.steps[step]) : null]));
		ratio = round2(vmResult.total / nativeResult.total);
		Object.assign(data, { native: nativeResult, stepRatios: ratios, totalRatio: ratio });
		if (repeat > 1) {
			// Alternate VM and native so neither gets a quieter host; the first pair carries the cold caches (page cache,
			// virtio-blk reads of a fresh disk), the rest are steady. The limit is judged on the best of each.
			const vmRuns = [vmResult];
			const nativeRuns = [nativeResult];
			for (let index = 1; index < repeat; index++) {
				const again = await runInVm();
				if (again.done.exitCode === 0 && again.result) vmRuns.push(again.result);
				const nativeAgain = await runNative();
				const parsed = parseWorkloadOutput(nativeAgain.stdout);
				if (nativeAgain.exitCode === 0 && parsed) nativeRuns.push(parsed);
			}
			const warmVm = vmRuns.length > 1 ? vmRuns.slice(1) : vmRuns;
			const warmNative = nativeRuns.length > 1 ? nativeRuns.slice(1) : nativeRuns;
			const bestVmSteps = bestSteps(warmVm);
			const bestNativeSteps = bestSteps(warmNative);
			const bestVm = Math.min(...vmRuns.map((run) => run.total));
			const bestNative = Math.min(...nativeRuns.map((run) => run.total));
			ratio = round2(bestVm / bestNative);
			Object.assign(data, {
				repeat,
				runs: { vm: vmRuns.map((run) => run.total), native: nativeRuns.map((run) => run.total) },
				firstRatio: round2(vmResult.total / nativeResult.total),
				bestVm,
				bestNative,
				warmStepRatios: Object.fromEntries(Object.keys(bestVmSteps).map((step) => [step, bestNativeSteps[step] ? round2(bestVmSteps[step] / bestNativeSteps[step]) : null])),
				totalRatio: ratio,
			});
		}
		checks.push(check(`total VM/native <= ${ctx.opts.maxRatio}`, ratio <= ctx.opts.maxRatio, ratio));
	}
	const shown = data.repeat ? `best of ${data.repeat}: VM ${data.bestVm}s / native ${data.bestNative}s = ${ratio}x (first run ${data.firstRatio}x)` : `VM ${vmResult?.total}s / native ${nativeResult?.total}s = ${ratio}x`;
	return { checks, data, headline: ratio === null ? "no ratio" : shown };
}

async function phaseDensity(ctx) {
	const spec = SIZES.find((size) => size.name === ctx.opts.densitySize) ?? SIZES[0];
	const count = ctx.opts.vms;
	const steps = ctx.opts.densitySteps;
	const ids = Array.from({ length: count }, (_, index) => `${ctx.opts.prefix}-${ctx.run}-d${String(index + 1).padStart(2, "0")}`);
	const samples = [];
	const sampler = ctx.probe?.sample ? setInterval(() => samples.push(ctx.probe.sample()), ctx.opts.sampleMs ?? 2000) : null;
	sampler?.unref?.();
	if (ctx.probe?.sample) samples.push(ctx.probe.sample());
	const run = async (id) => {
		const result = await sh(ctx, id, `# acc:workload\nnode /workspace/acceptance-workload.mjs ${workloadArgs(steps, spec.cpu, "/workspace/acc-wl", ["--mem-mb", "1024"]).join(" ")}`, { timeoutMs: 900_000 });
		return { ms: result.ms, exitCode: result.exitCode, parsed: parseWorkloadOutput(result.stdout) };
	};
	try {
		let started = performance.now();
		const admitted = [];
		const refused = [];
		await pool(ids, 8, async (id) => {
			ctx.created.add(id);
			try {
				await ctx.client.create({ id, cpu: spec.cpu, memoryMiB: spec.memoryMiB, diskMiB: spec.diskMiB });
				await writeWorkload(ctx, id, "/workspace/acceptance-workload.mjs");
				admitted.push(id);
			} catch (error) {
				refused.push(`${id}: ${String(error?.message).slice(0, 120)}`);
			}
		});
		const createAllMs = ms(started);
		if (!admitted.length) return { checks: [check(`all ${count} VMs admitted`, false, refused[0])], data: { admitted: 0, refused }, headline: "none admitted" };
		const solo = await run(admitted[0]);
		started = performance.now();
		const together = await Promise.all(admitted.map(run));
		const wallAll = ms(started);
		const soloMs = solo.ms;
		const slowdowns = together.map((result) => result.ms / soloMs);
		const memory = samples.map((sample) => sample.availableMiB).filter(Number.isFinite);
		const summary = samples.length
			? {
					minAvailableMiB: Math.min(...memory),
					maxRssTotalMiB: Math.max(...samples.map((sample) => sample.rssTotalMiB)),
					maxRssAvgMiB: Math.max(...samples.map((sample) => sample.rssAvgMiB)),
					avgCpuBusyPercent: Math.round(samples.reduce((sum, sample) => sum + sample.cpuBusyPercent, 0) / samples.length),
					maxCpuBusyPercent: Math.max(...samples.map((sample) => sample.cpuBusyPercent)),
					samples: samples.length,
				}
			: null;
		const spread = stats(slowdowns);
		const checks = [
			check(`all ${count} VMs admitted`, admitted.length === count, `${admitted.length}${refused.length ? ` (${refused[0]})` : ""}`),
			check("every VM finished its workload", together.every((result) => result.exitCode === 0 && result.parsed), together.filter((result) => result.exitCode !== 0).length),
			check(`the host kept >= ${ctx.opts.minHostFreeMiB} MiB free`, !summary || summary.minAvailableMiB >= ctx.opts.minHostFreeMiB, summary?.minAvailableMiB),
		];
		return {
			checks,
			data: { size: spec.name, vms: count, admitted: admitted.length, createAllMs, soloMs, wallAllMs: wallAll, slowdown: { p50: Number(spread.p50.toFixed(2)), p95: Number(spread.p95.toFixed(2)), max: Number(spread.max.toFixed(2)) }, steps: solo.parsed?.steps ?? null, host: summary },
			headline: `${admitted.length} VMs: solo ${(soloMs / 1000).toFixed(1)}s, together p50 x${spread.p50.toFixed(2)} p95 x${spread.p95.toFixed(2)}, all done in ${(wallAll / 1000).toFixed(1)}s`,
		};
	} finally {
		if (sampler) clearInterval(sampler);
	}
}

async function phaseLifecycle(ctx) {
	const vm = await ensureVm(ctx, "medium", "medium");
	const checks = [];
	const data = {};
	const mark = await sh(ctx, vm.id, `# acc:marker-write
echo kept > /workspace/acc-marker
setsid nohup sleep 3000 >/dev/null 2>&1 &
echo "pid=$!"`);
	const pid = keyValues(mark.stdout).pid;
	let started = performance.now();
	await ctx.client.pause(vm.id);
	data.pauseMs = ms(started);
	started = performance.now();
	await ctx.client.resume(vm.id);
	data.resumeMs = ms(started);
	started = performance.now();
	const afterResume = await sh(ctx, vm.id, `# acc:marker-check\ncat /workspace/acc-marker; kill -0 ${Number(pid) || 0} && echo process=alive || echo process=gone`);
	data.firstExecAfterResumeMs = ms(started);
	checks.push(check("exec works after pause and resume", afterResume.exitCode === 0, afterResume.stderr.slice(0, 120)));
	checks.push(check("memory survived the pause (the background process is alive)", /process=alive/.test(afterResume.stdout)));
	if (!ctx.hooks?.stop) {
		checks.push(check("stop and start", true, "skipped: needs --inproc (the agent has no stop route; its idle reaper stops machines)"));
		return { checks, data, headline: `pause ${data.pauseMs} ms, resume ${data.resumeMs} ms` };
	}
	await ctx.hooks.stop(vm.id);
	const described = await ctx.client.describe(vm.id);
	checks.push(check("a stopped machine reads as not running", described.state !== "running", described.state));
	started = performance.now();
	const afterStart = await sh(ctx, vm.id, `# acc:marker-check\ncat /workspace/acc-marker; kill -0 ${Number(pid) || 0} 2>/dev/null && echo process=alive || echo process=gone`);
	data.coldStartToFirstExecMs = ms(started);
	checks.push(check("a stop and a start keep the disk", /kept/.test(afterStart.stdout) && afterStart.exitCode === 0, afterStart.stdout.slice(0, 60)));
	checks.push(check("a start is a cold boot (the background process is gone)", /process=gone/.test(afterStart.stdout)));
	return { checks, data, headline: `pause ${data.pauseMs} ms, resume ${data.resumeMs} ms, cold start to exec ${data.coldStartToFirstExecMs} ms` };
}

async function phaseCleanup(ctx) {
	const checks = [];
	const failures = [];
	await pool([...ctx.created], 8, async (id) => {
		try {
			await ctx.client.remove(id);
		} catch (error) {
			failures.push(`${id}: ${String(error?.message).slice(0, 100)}`);
		}
	});
	for (const name of ctx.templatesMade) {
		try {
			await ctx.client.removeTemplate(name);
		} catch (error) {
			failures.push(`template ${name}: ${String(error?.message).slice(0, 100)}`);
		}
	}
	const leftovers = [];
	await pool([...ctx.created], 8, async (id) => {
		const state = await ctx.client.describe(id).catch(() => ({ state: "unknown" }));
		if (state.state !== "missing") leftovers.push(id);
	});
	const templates = await ctx.client.templates().catch(() => []);
	const health = await ctx.client.health();
	const listed = ctx.hooks?.listIds ? (await ctx.hooks.listIds()).filter((id) => ctx.created.has(id)) : [];
	checks.push(check("every removal answered", failures.length === 0, failures[0]));
	checks.push(check("every machine it made reads as missing", leftovers.length === 0, leftovers.slice(0, 3).join(",")));
	checks.push(check("its templates are gone", [...ctx.templatesMade].every((name) => !(templates ?? []).some((template) => template.name === name))));
	if (ctx.baseline) checks.push(check("the host's machine count is back to where it started", (health.workspaces ?? 0) + (health.stopped ?? 0) <= ctx.baseline.workspaces + ctx.baseline.stopped, `${(health.workspaces ?? 0) + (health.stopped ?? 0)} vs ${ctx.baseline.workspaces + ctx.baseline.stopped}`));
	if (ctx.hooks?.listIds) checks.push(check("the backend lists none of them", listed.length === 0, listed.join(",")));
	return { checks, data: { removed: ctx.created.size, templatesRemoved: ctx.templatesMade.size }, headline: `${ctx.created.size} machines, ${ctx.templatesMade.size} templates removed` };
}

const PHASES = { 1: phaseHealth, 2: phaseSizes, 3: phaseExecLatency, 4: phaseTerminal, 5: phaseCheckout, 6: phaseForkAndTemplate, 7: phaseNetwork, 8: phaseRealWork, 9: phaseDensity, 10: phaseLifecycle, 11: phaseCleanup };

/** Hides the secrets from anything the driver prints. */
export function scrubber(secrets) {
	const list = secrets.filter((secret) => typeof secret === "string" && secret.length >= 8);
	return (text) => list.reduce((out, secret) => out.split(secret).join("[redacted]"), text);
}

/**
 * Runs the chosen phases in order (11, the cleanup, last: it runs whenever anything was made, unless `keep`),
 * printing one JSON line per phase through `out`. Returns {ok, results}.
 */
export async function runAcceptance({ client, options = {}, probe = null, hooks = null, out = (line) => console.log(line), secrets = [], run = randomBytes(3).toString("hex") }) {
	const opts = { ...DEFAULTS, ...options };
	const scrub = scrubber([...secrets, opts.checkoutToken]);
	const ctx = { client, opts, probe, hooks, run, vms: new Map(), created: new Set(), templatesMade: new Set(), baseline: null };
	const wanted = new Set(opts.phases ?? Object.keys(PHASES).map(Number));
	const results = [];
	const execute = async (number) => {
		const started = performance.now();
		let outcome;
		try {
			outcome = await PHASES[number](ctx);
		} catch (error) {
			outcome = { checks: [check("the phase ran to the end", false, String(error?.message ?? error).slice(0, 400))], data: {} };
		}
		const checks = outcome.checks ?? [];
		const result = { phase: number, name: PHASE_NAMES[number], ok: outcome.skipped ? true : checks.every((item) => item.ok), ...(outcome.skipped ? { skipped: outcome.skipped } : {}), ms: ms(started), headline: outcome.headline ?? outcome.skipped ?? "", checks, data: outcome.data ?? {} };
		results.push(result);
		out(scrub(JSON.stringify(result)));
	};
	for (const number of [...wanted].filter((number) => number !== 11).sort((a, b) => a - b)) if (PHASES[number]) await execute(number);
	if (!opts.keep && (wanted.has(11) || ctx.created.size || ctx.templatesMade.size)) await execute(11);
	return { ok: results.every((result) => result.ok), results, ctx };
}

/** The human summary: one row per phase, then every failed check. */
export function summaryTable(results) {
	const rows = results.map((result) => [String(result.phase), result.name, result.skipped ? "SKIP" : result.ok ? "PASS" : "FAIL", `${(result.ms / 1000).toFixed(1)}s`, result.headline ?? ""]);
	const widths = [0, 1, 2, 3].map((column) => Math.max(...rows.map((row) => row[column].length), ["#", "phase", "result", "time"][column].length));
	const line = (row) => `${row[0].padEnd(widths[0])}  ${row[1].padEnd(widths[1])}  ${row[2].padEnd(widths[2])}  ${row[3].padStart(widths[3])}  ${row[4]}`;
	const failed = results.flatMap((result) => result.checks.filter((item) => !item.ok).map((item) => `  FAIL phase ${result.phase} (${result.name}): ${item.name}${item.detail === undefined ? "" : ` [${item.detail}]`}`));
	return [line(["#", "phase", "result", "time", "what it measured"]), ...rows.map(line), "", failed.length ? failed.join("\n") : "all assertions passed"].join("\n");
}

/** The agent in this process, on a fresh keypair: for a host whose own agent is stopped (--inproc), and for tests. */
export async function startInProcessHost({ backend, workspaceOptions = {}, host = "127.0.0.1", port = 0 }) {
	const { createWorkspaces } = await import("../workspaces.mjs");
	const { createWorkspaceHostServer } = await import("../server.mjs");
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	const workspaces = createWorkspaces({ backend, ...workspaceOptions });
	const server = createWorkspaceHostServer({ publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"), workspaces, log: { error() {}, warn() {}, log() {} } });
	await new Promise((resolve) => server.listen(port, host, resolve));
	return {
		url: `http://${host}:${server.address().port}`,
		signingKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
		/** The agent's own workspaces object: a driver that runs the idle reaper itself (soak.mjs) needs it. */
		workspaces,
		hooks: { stop: (id) => backend.stop(id), listIds: () => backend.listIds() },
		close: () =>
			new Promise((resolve) => {
				server.closeAllConnections?.();
				server.close(() => resolve());
			}),
	};
}

/** The backend `--inproc` builds, and the runtime /health should report for it (docker: gVisor's runsc by default). */
export function inprocRuntimeSettings(runtime, expectRuntime) {
	const chosen = runtime ?? "firecracker";
	if (!["firecracker", "docker"].includes(chosen)) throw new Error(`--runtime must be firecracker or docker (got "${chosen}")`);
	return { runtime: chosen, expectRuntime: expectRuntime ?? (chosen === "docker" ? "runsc" : undefined) };
}

const USAGE = `Firecracker host acceptance and benchmark.

  node infra/workspace-host/image/acceptance.mjs --inproc [flags]       on the host, with its agent stopped
  HOST_URL=... HOST_SIGNING_KEY=... node infra/workspace-host/image/acceptance.mjs [flags]   against a running agent

  --phases 1,2,3     only these phases (default all; the cleanup still runs unless --keep)
  --vms N            machines in the density phase (default ${DEFAULTS.vms})
  --keep             leave everything it made in place
  --inproc           build the agent in this process on the Firecracker backend (needs root, /dev/kvm, the image)
  --expect-runtime R the runtime /health must report (default ${DEFAULTS.expectRuntime}; runsc with --runtime docker)
  --runtime R        with --inproc: firecracker (default) or docker, to run the same benchmark on gVisor containers
  --density-size S, --bench-size S    small|medium|large|ultra (defaults ${DEFAULTS.densitySize}, ${DEFAULTS.benchSize})
  --max-ratio X, --max-exec-p95 MS, --max-fork-s S, --min-host-free-mib MiB    thresholds
  --checkout-url U, --checkout-ref R     the repository for phase 5 (CHECKOUT_TOKEN for a private one)
  --bench-repeat N   phase 8: run the VM and native workload N times alternately; judge the best of each (default 1)
  --no-native        skip the native run in phase 8      --insecure   accept a self-signed TLS certificate
Environment: HOST_URL, HOST_SIGNING_KEY (or HOST_TOKEN): base64 PKCS8 Ed25519 key the host trusts; HOST_PRIVATE_IP.`;

export async function main(argv = process.argv.slice(2), env = process.env) {
	const { values } = parseArgs({
		args: argv,
		options: {
			phases: { type: "string" },
			vms: { type: "string" },
			keep: { type: "boolean" },
			inproc: { type: "boolean" },
			url: { type: "string" },
			"expect-runtime": { type: "string" },
			runtime: { type: "string" },
			"density-size": { type: "string" },
			"bench-size": { type: "string" },
			"max-ratio": { type: "string" },
			"max-exec-p95": { type: "string" },
			"max-fork-s": { type: "string" },
			"min-host-free-mib": { type: "string" },
			"checkout-url": { type: "string" },
			"checkout-ref": { type: "string" },
			"no-native": { type: "boolean" },
			"bench-repeat": { type: "string" },
			insecure: { type: "boolean" },
			help: { type: "boolean" },
		},
	});
	if (values.help) return void console.error(USAGE);
	if (values.insecure) process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
	const number = (value) => (value === undefined ? undefined : Number(value));
	const inproc = inprocRuntimeSettings(values.runtime, values["expect-runtime"]);
	const options = Object.fromEntries(
		Object.entries({
			phases: values.phases ? values.phases.split(",").map(Number) : undefined,
			vms: number(values.vms),
			keep: values.keep,
			expectRuntime: inproc.expectRuntime,
			densitySize: values["density-size"],
			benchSize: values["bench-size"],
			maxRatio: number(values["max-ratio"]),
			maxExecP95Ms: number(values["max-exec-p95"]),
			maxForkSeconds: number(values["max-fork-s"]),
			minHostFreeMiB: number(values["min-host-free-mib"]),
			checkoutUrl: values["checkout-url"],
			checkoutRef: values["checkout-ref"],
			noNative: values["no-native"],
			benchRepeat: number(values["bench-repeat"]),
			checkoutToken: env.CHECKOUT_TOKEN || undefined,
			hostPrivateIp: env.HOST_PRIVATE_IP || undefined,
		}).filter(([, value]) => value !== undefined),
	);
	let host;
	let url = values.url ?? env.HOST_URL;
	let signingKey = env.HOST_SIGNING_KEY ?? env.HOST_TOKEN;
	let hooks = null;
	let probe = null;
	if (values.inproc) {
		const { createHostBackend } = await import("../server.mjs");
		const backend = await createHostBackend({ env: { ...env, WORKSPACE_HOST_RUNTIME: inproc.runtime }, directory: join(HERE, "..") });
		host = await startInProcessHost({ backend });
		({ url, signingKey, hooks } = host);
		probe = createLocalProbe();
	} else {
		if (!url || !signingKey) throw new Error("Set HOST_URL and HOST_SIGNING_KEY (or HOST_TOKEN), or pass --inproc.\n" + USAGE);
		probe = env.HOST_LOCAL === "1" ? createLocalProbe() : null;
	}
	try {
		const client = createHostClient({ url, signingKey });
		const { ok, results } = await runAcceptance({ client, options, probe, hooks, secrets: [signingKey, env.CHECKOUT_TOKEN ?? ""] });
		console.error(`\n${summaryTable(results)}`);
		console.log(JSON.stringify({ phase: "summary", ok, failed: results.filter((result) => !result.ok).map((result) => result.phase) }));
		process.exitCode = ok ? 0 : 1;
	} finally {
		await host?.close();
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	main().catch((error) => {
		console.error(String(error?.stack ?? error));
		process.exit(2);
	});
}
