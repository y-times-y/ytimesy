// A fake host for the Firecracker backend's tests: an in-memory file system, a command runner that
// understands the few commands the backend uses (cp, truncate, e2fsck, resize2fs, ip, iptables, sysctl),
// fake Firecracker processes (with their API and guestd), and a recording of everything done, in order.
// Nothing here touches the real machine.
import { EventEmitter } from "node:events";
import { posix } from "node:path";
import { Duplex, Readable } from "node:stream";
import { GuestError } from "./guestd/client.mjs";

const MIB = 1024 * 1024;
const enoent = (path) => Object.assign(new Error(`ENOENT: no such file or directory, '${path}'`), { code: "ENOENT" });

export function memoryFs(files = {}) {
	/** path -> {size, content?, mtimeMs} */
	const entries = new Map();
	const dirs = new Set(["/"]);
	let clock = 1_000_000;
	const touchDirs = (path) => {
		for (let dir = posix.dirname(path); !dirs.has(dir); dir = posix.dirname(dir)) dirs.add(dir);
	};
	const put = (path, entry) => {
		touchDirs(path);
		entries.set(path, { mtimeMs: (clock += 1000), ...entry });
	};
	for (const [path, size] of Object.entries(files)) put(path, { size });
	return {
		entries,
		dirs,
		put,
		async mkdir(path, { recursive } = {}) {
			if (recursive) {
				for (let dir = path; !dirs.has(dir); dir = posix.dirname(dir)) dirs.add(dir);
			} else dirs.add(path);
		},
		async rm(path, { recursive = false, force = false } = {}) {
			const prefix = `${path}/`;
			let found = entries.delete(path) || dirs.delete(path);
			for (const key of [...entries.keys()]) if (key.startsWith(prefix)) found = entries.delete(key) || found;
			for (const key of [...dirs]) if (key.startsWith(prefix)) found = dirs.delete(key) || found;
			if (!found && !force) throw enoent(path);
			void recursive;
		},
		async readFile(path, encoding) {
			const entry = entries.get(path);
			if (!entry || entry.content === undefined) throw enoent(path);
			return encoding ? entry.content.toString(encoding) : Buffer.from(entry.content);
		},
		async writeFile(path, data) {
			put(path, { size: Buffer.byteLength(data), content: Buffer.from(data) });
		},
		async readdir(path) {
			const prefix = path.endsWith("/") ? path : `${path}/`;
			if (!dirs.has(path) && ![...entries.keys()].some((key) => key.startsWith(prefix))) throw enoent(path);
			const names = new Set();
			for (const key of [...entries.keys(), ...dirs]) if (key.startsWith(prefix) && key !== path) names.add(key.slice(prefix.length).split("/")[0]);
			return [...names];
		},
		async stat(path) {
			const entry = entries.get(path);
			if (entry) return { size: entry.size, blocks: Math.ceil((entry.used ?? Math.min(entry.size, 300 * MIB)) / 512), mtimeMs: entry.mtimeMs, isFile: () => true, isDirectory: () => false };
			if (dirs.has(path)) return { size: 0, blocks: 0, mtimeMs: 0, isFile: () => false, isDirectory: () => true };
			throw enoent(path);
		},
		async rename(from, to) {
			const entry = entries.get(from);
			if (!entry) throw enoent(from);
			entries.delete(from);
			put(to, entry);
		},
		async link(from, to) {
			const entry = entries.get(from);
			if (!entry) throw enoent(from);
			put(to, { ...entry });
		},
		has: (path) => entries.has(path) || dirs.has(path),
	};
}

const ok = (stdout = "") => ({ stdout: Buffer.from(stdout), stderr: Buffer.alloc(0), exitCode: 0 });

/**
 * The world: `fs`, `run`, `spawnVm`, `api`, `guestClient`, `killPid`, `isAlive`, `readProc`, `spawnTar` and
 * a `log` of everything the backend did, in order. `vms` are the fake Firecracker processes.
 */
export function createWorld({ files = { "/fc/images/base.ext4": 16384 * MIB, "/fc/images/vmlinux": 20 * MIB }, bootsAfterPings = 2 } = {}) {
	const fs = memoryFs(files);
	const log = [];
	const vms = new Map(); // pid -> vm
	let nextPid = 4000;
	const world = {
		fs,
		log,
		vms,
		/** Overrides a test can set. */
		failCommand: null, // (command, args) => result | undefined
		bootsAfterPings,
		guestExec: null, // (request, io) => result | undefined
		guestBroken: false,
		shutdownLeavesVmRunning: false,
		procStat: new Map(),
		/** pid -> the VMM's VmRSS in MiB (default 250), and what an idle guest reports free after a trim. */
		rssMiB: new Map(),
		guestFreeMiB: 3000,
		uptime: 5000,
		tar: [],
	};

	// The newest process wins: a machine that was started again has the same paths as its dead predecessor.
	const byPath = (key, path) => [...vms.values()].reverse().find((vm) => vm[key] === path);

	world.run = async (command, args, options = {}) => {
		log.push(["run", command, ...args]);
		const override = world.failCommand?.(command, args, options);
		if (override) return override;
		if (command === "cp") {
			const [src, dest] = args.slice(-2);
			const entry = fs.entries.get(src);
			if (!entry) return { stdout: Buffer.alloc(0), stderr: Buffer.from(`cp: cannot stat '${src}'`), exitCode: 1 };
			fs.put(dest, { size: entry.size, content: entry.content, used: entry.used, ...(entry.meta ? { meta: structuredClone(entry.meta) } : {}) });
			return ok();
		}
		if (command === "truncate") {
			const size = Number.parseInt(args[1], 10) * MIB;
			const path = args[2];
			const entry = fs.entries.get(path);
			fs.put(path, { ...entry, size });
			return ok();
		}
		return ok();
	};

	world.spawnVm = (command, args, options = {}) => {
		log.push(["spawn", command, ...args]);
		const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
		const chroot = flag("--chroot-base-dir");
		const configFile = flag("--config-file") ?? null;
		// With the jailer the VMM's paths are inside the jail.
		const configPath = chroot && configFile ? `${chroot}/firecracker/${flag("--id")}/root${configFile}` : configFile;
		const apiPath = flag("--api-sock") ?? null;
		const pid = nextPid++;
		const vm = { pid, command, args, apiPath, configPath, config: null, state: "Running", pings: 0, balloon: null, logPath: options.logPath, alive: true, id: flag("--id") };
		vms.set(pid, vm);
		// The config is on the fake disk once spawned; read it lazily.
		vm.load = async () => {
			if (!vm.config && configPath) vm.config = JSON.parse((await fs.readFile(configPath)).toString());
			return vm.config;
		};
		return { pid };
	};

	world.isAlive = (pid) => Boolean(vms.get(pid)?.alive);
	world.killPid = (pid, signal) => {
		log.push(["kill", pid, signal]);
		const vm = vms.get(pid);
		if (vm) vm.alive = false;
	};

	world.api = async (socketPath, method, path, body) => {
		log.push(["api", method, path, body ? JSON.stringify(body) : ""]);
		const vm = byPath("apiPath", socketPath) ?? [...vms.values()].find((candidate) => socketPath.endsWith("firecracker.socket") && candidate.alive);
		if (!vm?.alive) throw Object.assign(new Error("connect ENOENT"), { code: "ENOENT" });
		if (method === "GET" && path === "/") return { status: 200, body: { state: vm.state, id: vm.id } };
		if (method === "PATCH" && path === "/vm") {
			vm.state = body.state === "Paused" ? "Paused" : "Running";
			return { status: 204, body: null };
		}
		if (method === "PATCH" && path === "/balloon") {
			vm.balloon = body.amount_mib;
			return { status: 204, body: null };
		}
		return { status: 400, body: { fault_message: "unsupported in the fake" } };
	};

	world.guestClient = (vsockPath) => {
		const locate = async () => {
			for (const candidate of vms.values()) await candidate.load?.();
			return [...vms.values()].reverse().find((candidate) => {
				const uds = candidate.config?.vsock?.uds_path;
				if (!uds) return false;
				return uds === "/v.sock" ? vsockPath.endsWith(uds) && vsockPath.includes(candidate.id ?? "") : uds === vsockPath;
			});
		};
		const live = async () => {
			const found = await locate();
			if (!found?.alive || world.guestBroken) throw new GuestError("transport", `cannot connect to ${vsockPath}`);
			if (found.state === "Paused") throw new GuestError("transport", "the guest is paused");
			return found;
		};
		return {
			async ping() {
				const found = await live();
				found.pings += 1;
				if (found.pings <= world.bootsAfterPings) throw new GuestError("closed", "the guest is still booting");
				log.push(["guest", "ping"]);
				return { ok: true };
			},
			async sync() {
				await live();
				log.push(["guest", "sync"]);
				return { ok: true };
			},
			async setClock() {
				await live();
				log.push(["guest", "setclock"]);
				return { ok: true };
			},
			async trim() {
				const found = await live();
				log.push(["guest", "trim"]);
				await world.duringTrim?.(found);
				return { ok: true, memTotalMiB: 4096, memAvailableMiB: world.guestFreeMiB, memFreeMiB: world.guestFreeMiB };
			},
			async shutdown() {
				const found = await live();
				log.push(["guest", "shutdown"]);
				if (!world.shutdownLeavesVmRunning) found.alive = false;
				return { ok: true };
			},
			async exec(request, io = {}) {
				const found = await live();
				log.push(["guest", "exec", request, io.stdin ? Buffer.from(io.stdin).toString() : ""]);
				const answer = world.guestExec?.(request, io, found);
				if (answer instanceof Error) throw answer;
				return {
					stdout: Buffer.alloc(0),
					stderr: Buffer.alloc(0),
					exitCode: 0,
					signal: null,
					timedOut: false,
					truncated: false,
					stdoutTruncated: false,
					stderrTruncated: false,
					...(answer ?? {}),
				};
			},
			async pty(request) {
				await live();
				log.push(["guest", "pty", request]);
				const session = new EventEmitter();
				session.request = request;
				session.sent = [];
				session.write = async (chunk) => void session.sent.push(Buffer.from(chunk).toString());
				session.end = () => session.sent.push("<end>");
				session.resize = (cols, rows) => session.sent.push(`resize ${cols}x${rows}`);
				session.kill = (signal) => session.sent.push(`kill ${signal}`);
				session.close = () => session.sent.push("<close>");
				world.lastPty = session;
				// A test scripts the terminal here (its output, how it reacts to a resize).
				world.onPty?.(session, request);
				return session;
			},
			async connect(port) {
				await live();
				log.push(["guest", "connect", port]);
				const duplex = new Duplex({ read() {}, write(_c, _e, callback) { callback(); } });
				world.lastRelay = duplex;
				return duplex;
			},
			async tarIn(dir, input, options) {
				await live();
				const chunks = [];
				for await (const chunk of input) chunks.push(Buffer.from(chunk));
				world.tar.push({ dir, bytes: Buffer.concat(chunks).toString(), options });
				log.push(["guest", "tarIn", dir]);
			},
		};
	};

	world.readProc = async (path) => {
		if (path === "/proc/uptime") return `${world.uptime}.00 0.00`;
		const match = /^\/proc\/(\d+)\/(stat|cmdline|status)$/.exec(path);
		if (!match) throw enoent(path);
		const pid = Number(match[1]);
		if (match[2] === "cmdline") {
			if (!world.isAlive(pid)) throw enoent(path);
			return "firecracker\0--api-sock\0x";
		}
		if (match[2] === "status") {
			if (!world.isAlive(pid)) throw enoent(path);
			return `Name:\tfirecracker\nVmRSS:\t${(world.rssMiB.get(pid) ?? 250) * 1024} kB\n`;
		}
		const stat = world.procStat.get(pid);
		if (!stat) throw enoent(path);
		// pid (comm) S ppid ... utime(14) stime(15) ... starttime(22)
		const fields = Array(40).fill("0");
		fields[0] = "S";
		fields[11] = String(stat.utime);
		fields[12] = String(stat.stime);
		fields[19] = String(stat.starttime);
		return `${pid} (firecracker) ${fields.join(" ")}`;
	};

	world.spawnTar = (hostPath) => {
		log.push(["tar", hostPath]);
		return Readable.from([Buffer.from(`tar of ${hostPath}`)]);
	};

	world.sleep = async () => {};
	let tick = 0;
	world.now = () => (tick += 100);
	return world;
}

/** The options every backend test passes. */
export function backendOptions(world, extra = {}) {
	return {
		dir: "/fc",
		kernelPath: "/fc/images/vmlinux",
		firecrackerBin: "/usr/local/bin/firecracker",
		run: world.run,
		fs: world.fs,
		spawnVm: world.spawnVm,
		api: world.api,
		guestClient: world.guestClient,
		killPid: world.killPid,
		isAlive: world.isAlive,
		readProc: world.readProc,
		spawnTar: world.spawnTar,
		sleep: world.sleep,
		now: world.now,
		statfs: () => ({ bavail: 600_000, bsize: MIB }),
		bootTimeoutMs: 2000,
		stopGraceMs: 1000,
		...extra,
	};
}
