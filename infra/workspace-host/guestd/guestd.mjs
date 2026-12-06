#!/usr/bin/env node
// guestd: the daemon inside a Firecracker workspace guest. The host agent talks
// to it instead of `docker exec`: run a command, open a terminal, relay a port,
// move a tar stream, sync the disks, power off.
//
// Transport. Firecracker exposes the guest's vsock to the host as a unix socket
// (the host connects and sends "CONNECT <port>\n"). Node has no AF_VSOCK, so
// guestd listens on a unix socket inside the guest and a bridge (socat's
// VSOCK-LISTEN, or vsock-bridge.py) forwards each vsock connection to it. One
// request per connection: the stream carries that request's input and output,
// so a long-running terminal and a quick command never share a channel.
//
// Wire format (both directions): frames of [type u8][length u32 BE][payload].
//   client -> guestd  REQ 0x01 (JSON, first frame, exactly once)
//                     STDIN 0x02 (bytes)  STDIN_END 0x03
//                     RESIZE 0x04 (JSON {cols, rows})  KILL 0x05 (JSON {signal})
//   guestd -> client  STDOUT 0x81  STDERR 0x82 (bytes)
//                     EXIT 0x83 (JSON)  ERROR 0x84 (JSON {code, message})
//                     READY 0x85 (JSON)  RESULT 0x86 (JSON, one-shot operations)
//
// Operations (REQ.op): exec, pty, connect, tar_in, tar_out, ping, sync,
// setclock, trim, shutdown. Dependency-free; runs on node 22.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import { pathToFileURL } from "node:url";

export const GUESTD_VERSION = "1";

export const FRAME = Object.freeze({
	REQ: 0x01,
	STDIN: 0x02,
	STDIN_END: 0x03,
	RESIZE: 0x04,
	KILL: 0x05,
	STDOUT: 0x81,
	STDERR: 0x82,
	EXIT: 0x83,
	ERROR: 0x84,
	READY: 0x85,
	RESULT: 0x86,
});
const KNOWN_TYPES = new Set(Object.values(FRAME));

// The host agent's own limits (workspaces.mjs): the same caps and semantics, so a
// command behaves the same whichever runtime ran it.
export const LIMITS = Object.freeze({
	maxFrameBytes: 16 * 1024 * 1024,
	chunkBytes: 64 * 1024,
	maxOutputBytes: 8 * 1024 * 1024,
	maxOutputCeiling: 64 * 1024 * 1024,
	defaultExecMs: 120_000,
	maxExecMs: 900_000,
	killAfterMs: 5_000,
	pipeGraceMs: 300,
	connectMs: 10_000,
});

const SIGNALS = new Set(["SIGTERM", "SIGKILL", "SIGINT", "SIGHUP", "SIGQUIT", "SIGUSR1", "SIGUSR2", "SIGSTOP", "SIGCONT"]);
const EMPTY = Buffer.alloc(0);

export class ProtocolError extends Error {
	constructor(message) {
		super(message);
		this.code = "protocol";
	}
}
class RequestError extends Error {
	constructor(code, message) {
		super(message);
		this.code = code;
	}
}
const invalid = (message) => new RequestError("invalid", message);

export function encodeFrame(type, payload = EMPTY) {
	const body = typeof payload === "string" ? Buffer.from(payload, "utf8") : payload;
	const header = Buffer.allocUnsafe(5);
	header.writeUInt8(type, 0);
	header.writeUInt32BE(body.length, 1);
	return body.length ? Buffer.concat([header, body]) : header;
}
export const jsonFrame = (type, value) => encodeFrame(type, JSON.stringify(value));

/** Splits a byte stream into frames; throws ProtocolError on an unknown type or an oversized length (before buffering it). */
export class FrameDecoder {
	constructor(maxFrameBytes = LIMITS.maxFrameBytes) {
		this.max = maxFrameBytes;
		this.buffer = EMPTY;
	}
	push(chunk) {
		this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
		const frames = [];
		for (;;) {
			if (this.buffer.length < 5) break;
			const type = this.buffer.readUInt8(0);
			const length = this.buffer.readUInt32BE(1);
			if (!KNOWN_TYPES.has(type)) throw new ProtocolError(`unknown frame type 0x${type.toString(16)}`);
			if (length > this.max) throw new ProtocolError(`frame of ${length} bytes exceeds the ${this.max} byte limit`);
			if (this.buffer.length < 5 + length) break;
			frames.push({ type, payload: this.buffer.subarray(5, 5 + length) });
			this.buffer = this.buffer.subarray(5 + length);
		}
		return frames;
	}
}

/** /etc/passwd text -> Map of name -> {name, uid, gid, home, shell}. Malformed lines are skipped. */
export function parsePasswd(text) {
	const users = new Map();
	for (const line of String(text).split("\n")) {
		if (!line || line.startsWith("#")) continue;
		const parts = line.split(":");
		if (parts.length < 7) continue;
		const uid = Number(parts[2]);
		const gid = Number(parts[3]);
		if (!Number.isInteger(uid) || !Number.isInteger(gid)) continue;
		users.set(parts[0], { name: parts[0], uid, gid, home: parts[5], shell: parts[6] });
	}
	return users;
}

const isEnvName = (name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);
const positiveInteger = (value, max) => Number.isInteger(value) && value > 0 && value <= max;
const hasNul = (value) => typeof value === "string" && value.includes("\0");

function parseCommand(req, { allowStdinTimeout = true } = {}) {
	const { command, argv, cwd = "/", env = {}, timeoutMs = LIMITS.defaultExecMs, user } = req;
	let args;
	if (argv !== undefined) {
		if (!Array.isArray(argv) || argv.length === 0 || argv.some((arg) => typeof arg !== "string" || hasNul(arg))) {
			throw invalid("argv must be a non-empty array of strings");
		}
		args = argv;
	} else {
		if (typeof command !== "string" || command.length === 0 || hasNul(command)) throw invalid("command must be a non-empty string");
		args = ["bash", "-lc", command];
	}
	if (typeof cwd !== "string" || !cwd.startsWith("/") || hasNul(cwd)) throw invalid("cwd must be an absolute path");
	if (allowStdinTimeout && !positiveInteger(timeoutMs, LIMITS.maxExecMs)) {
		throw invalid(`timeoutMs must be an integer in [1, ${LIMITS.maxExecMs}]`);
	}
	if (!env || typeof env !== "object" || Array.isArray(env)) throw invalid("env must be an object");
	for (const [name, value] of Object.entries(env)) {
		if (!isEnvName(name) || typeof value !== "string" || hasNul(value)) throw invalid(`env ${name} is not valid`);
	}
	if (user !== undefined && (typeof user !== "string" || !user || hasNul(user))) throw invalid("user must be a name");
	return { args, cwd, env, timeoutMs, user };
}

function parseMaxOutput(value) {
	if (value === undefined) return LIMITS.maxOutputBytes;
	if (!positiveInteger(value, LIMITS.maxOutputCeiling)) throw invalid(`maxOutputBytes must be an integer in [1, ${LIMITS.maxOutputCeiling}]`);
	return value;
}

const parseDimension = (value, name) => {
	if (!positiveInteger(value, 1000)) throw invalid(`${name} must be an integer in [1, 1000]`);
	return value;
};

// The command runs in `cwd` (a missing directory is a failed command, exit 1, as
// on the host agent), then becomes the real command so signals reach it.
const CD_WRAPPER = 'cd -- "$1" || exit 1; shift; exec "$@"';

// Terminal helper. Node has no pty and node-pty is a native addon (a compiler in
// the image, a per-arch build), while python3's stdlib has pty and is already in
// the guest image, so a terminal is a small python process: it forks the command
// under a pty, shuttles bytes (stdin -> pty, pty -> stdout), and takes control
// lines on fd 3 ("resize COLS ROWS", "signal N"). It exits with the command's
// status (128 + signal when signalled). Resizing is an ioctl on the pty master,
// so no tty path has to be recorded and stty is not needed.
const PTY_HELPER = `
import os, sys, pty, select, signal, struct, fcntl, termios, errno
cols, rows, cwd = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
argv = sys.argv[4:]
def winsize(fd, c, r):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))
pid, master = pty.fork()
if pid == 0:
    try:
        winsize(0, cols, rows)
        os.chdir(cwd)
    except OSError as e:
        sys.stderr.write("cd: %s: %s\\n" % (cwd, e.strerror)); sys.stderr.flush(); os._exit(1)
    try:
        os.execvp(argv[0], argv)
    except OSError as e:
        sys.stderr.write("%s: %s\\n" % (argv[0], e.strerror)); sys.stderr.flush(); os._exit(127)
def write_all(fd, data):
    while data:
        n = os.write(fd, data)
        data = data[n:]
stdin_open, ctl_open, ctl = True, True, b""
while True:
    fds = [master]
    if stdin_open: fds.append(0)
    if ctl_open: fds.append(3)
    try:
        ready, _, _ = select.select(fds, [], [])
    except InterruptedError:
        continue
    if 3 in ready:
        data = os.read(3, 4096)
        if not data:
            ctl_open = False
            try: os.killpg(pid, signal.SIGHUP)
            except OSError: pass
        ctl += data
        while b"\\n" in ctl:
            line, ctl = ctl.split(b"\\n", 1)
            parts = line.decode().split()
            try:
                if parts[0] == "resize": winsize(master, int(parts[1]), int(parts[2]))
                elif parts[0] == "signal": os.killpg(pid, int(parts[1]))
            except (OSError, ValueError, IndexError):
                pass
    if 0 in ready:
        data = os.read(0, 65536)
        if not data: stdin_open = False
        else:
            try: write_all(master, data)
            except OSError: pass
    if master in ready:
        try:
            data = os.read(master, 65536)
        except OSError as e:
            data = b""
        if not data: break
        write_all(1, data)
_, status = os.waitpid(pid, 0)
sys.exit(os.WEXITSTATUS(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status))
`;

const defaultSync = () =>
	new Promise((resolve) => {
		const child = spawn("sync", { stdio: "ignore" });
		child.once("error", () => resolve());
		child.once("close", () => resolve());
	});
/**
 * Gives the guest's reclaimable memory back to its own free list: sync, drop page cache, dentries and inodes, compact.
 * The host-side balloon then takes what is free (Firecracker v1.10 has no free page reporting, so this is the only
 * way idle guest memory returns to the host). Each step is best effort: a guest that cannot write one still answers.
 */
const defaultTrimMemory = async () => {
	await defaultSync();
	for (const [file, value] of [
		["/proc/sys/vm/drop_caches", "3"],
		["/proc/sys/vm/compact_memory", "1"],
	]) {
		try {
			fs.writeFileSync(file, value);
		} catch {
			// not writable here (a test machine, a restricted guest)
		}
	}
};
const defaultSetClock = (unixMs) =>
	new Promise((resolve, reject) => {
		const child = spawn("date", ["-u", "-s", `@${(unixMs / 1000).toFixed(3)}`], { stdio: "ignore" });
		child.once("error", reject);
		child.once("close", (code) => (code === 0 ? resolve() : reject(new Error(`date exited ${code}`))));
	});
// Firecracker treats a guest reset as the end of the VM (boot arg reboot=k), so
// `reboot -f` is the power-off; sysrq is the fallback when the binary is missing.
const defaultPowerOff = () =>
	new Promise((resolve) => {
		const child = spawn("reboot", ["-f"], { stdio: "ignore" });
		const fallback = () => {
			try {
				fs.writeFileSync("/proc/sysrq-trigger", "b");
			} catch {}
			resolve();
		};
		child.once("error", fallback);
		child.once("close", (code) => (code === 0 ? resolve() : fallback()));
	});

function memory() {
	try {
		const text = fs.readFileSync("/proc/meminfo", "utf8");
		const kb = (name) => Number(new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(text)?.[1]);
		const total = kb("MemTotal");
		const available = kb("MemAvailable");
		if (total > 0 && available >= 0) return { memTotalMiB: Math.floor(total / 1024), memAvailableMiB: Math.floor(available / 1024) };
	} catch {}
	return { memTotalMiB: Math.floor(os.totalmem() / 1048576), memAvailableMiB: Math.max(1, Math.floor(os.freemem() / 1048576)) };
}

export function createGuestServer(options = {}) {
	const cfg = {
		defaultUser: undefined,
		passwdPath: "/etc/passwd",
		killAfterMs: LIMITS.killAfterMs,
		pipeGraceMs: LIMITS.pipeGraceMs,
		requestTimeoutMs: 10_000,
		maxSessions: 512,
		maxFrameBytes: LIMITS.maxFrameBytes,
		python: "python3",
		setClock: defaultSetClock,
		syncDisks: defaultSync,
		trimMemory: defaultTrimMemory,
		powerOff: defaultPowerOff,
		...options,
	};
	const sockets = new Set();
	let active = 0;

	function resolveUser(name) {
		const wanted = name ?? cfg.defaultUser;
		if (!wanted) return null;
		let text;
		try {
			text = fs.readFileSync(cfg.passwdPath, "utf8");
		} catch {
			throw new RequestError("internal", "cannot read the user database");
		}
		const found = parsePasswd(text).get(wanted);
		if (!found) throw invalid(`unknown user ${wanted}`);
		const self = process.getuid?.();
		if (found.uid === self) return { ...found, switchTo: false };
		if (self !== 0) throw invalid(`cannot run as ${wanted}: guestd is not root`);
		return { ...found, switchTo: true };
	}

	function baseEnvironment(target, extra) {
		const env = {
			PATH: process.env.PATH ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
			LANG: process.env.LANG ?? "C.UTF-8",
			HOME: target?.home ?? process.env.HOME ?? os.homedir(),
			...(target ? { USER: target.name, LOGNAME: target.name, SHELL: target.shell } : {}),
		};
		if (process.env.TZ) env.TZ = process.env.TZ;
		return { ...env, ...extra };
	}

	const spawnOwner = (target) => (target?.switchTo ? { uid: target.uid, gid: target.gid } : {});

	function handleConnection(socket) {
		sockets.add(socket);
		socket.setNoDelay(true);
		const decoder = new FrameDecoder(cfg.maxFrameBytes);
		let session = null;
		let closed = false;
		let ended = false;

		const send = (type, payload) => {
			if (closed || socket.destroyed || ended) return true;
			return socket.write(encodeFrame(type, payload));
		};
		const sendJson = (type, value) => send(type, JSON.stringify(value));
		const sendChunked = (type, buffer) => {
			let ok = true;
			for (let at = 0; at < buffer.length; at += LIMITS.chunkBytes) {
				ok = send(type, buffer.subarray(at, at + LIMITS.chunkBytes)) && ok;
			}
			return ok;
		};
		const end = () => {
			if (ended) return;
			ended = true;
			if (!socket.destroyed) socket.end();
		};
		const fail = (code, message) => {
			if (!ended && !closed) socket.write(jsonFrame(FRAME.ERROR, { code, message }));
			end();
		};
		const onDrain = (callback) => socket.once("drain", callback);
		const ctx = { send, sendJson, sendChunked, end, fail, onDrain };

		const requestTimer = setTimeout(() => fail("timeout", "no request received"), cfg.requestTimeoutMs);
		requestTimer.unref?.();

		const onFrame = ({ type, payload }) => {
			if (!session) {
				if (type !== FRAME.REQ) return fail("protocol", "the first frame must be a request");
				clearTimeout(requestTimer);
				let req;
				try {
					req = JSON.parse(payload.toString("utf8"));
				} catch {
					return fail("invalid", "the request is not valid JSON");
				}
				if (!req || typeof req !== "object" || Array.isArray(req)) return fail("invalid", "the request must be an object");
				if (active >= cfg.maxSessions) return fail("busy", "too many sessions");
				active += 1;
				try {
					session = start(req, ctx);
				} catch (error) {
					active -= 1;
					return fail(error.code ?? "internal", error.message);
				}
				session.counted = true;
				return;
			}
			try {
				switch (type) {
					case FRAME.REQ:
						return fail("protocol", "a connection carries one request");
					case FRAME.STDIN:
						if (session.stdin(payload) === false) {
							socket.pause();
							session.onStdinDrain(() => socket.resume());
						}
						return;
					case FRAME.STDIN_END:
						return session.stdinEnd();
					case FRAME.RESIZE: {
						const { cols, rows } = JSON.parse(payload.toString("utf8"));
						return session.resize(parseDimension(cols, "cols"), parseDimension(rows, "rows"));
					}
					case FRAME.KILL: {
						const { signal } = JSON.parse(payload.toString("utf8"));
						if (!SIGNALS.has(signal)) throw invalid(`unknown signal ${signal}`);
						return session.kill(signal);
					}
					default:
						return fail("protocol", `unexpected frame 0x${type.toString(16)} from the client`);
				}
			} catch (error) {
				fail(error.code ?? "invalid", error.message);
			}
		};

		socket.on("data", (chunk) => {
			let frames;
			try {
				frames = decoder.push(chunk);
			} catch (error) {
				return fail("protocol", error.message);
			}
			for (const frame of frames) {
				if (ended || closed) break;
				onFrame(frame);
			}
		});
		socket.on("error", () => {});
		socket.on("close", () => {
			closed = true;
			clearTimeout(requestTimer);
			sockets.delete(socket);
			if (session?.counted) {
				active -= 1;
				session.counted = false;
			}
			try {
				session?.dispose();
			} catch {}
		});
	}

	function start(req, ctx) {
		switch (req.op) {
			case "exec":
				return startExec(req, ctx);
			case "tar_in": {
				if (typeof req.dir !== "string" || !req.dir.startsWith("/") || hasNul(req.dir)) throw invalid("dir must be an absolute path");
				return startExec(
					{
						argv: ["bash", "-c", 'mkdir -p -- "$1" && exec tar -x -f - -C "$1"', "tar-in", req.dir],
						user: req.user,
						timeoutMs: req.timeoutMs ?? 10 * 60_000,
					},
					ctx,
					{ unlimitedOutput: true },
				);
			}
			case "tar_out": {
				if (typeof req.dir !== "string" || !req.dir.startsWith("/") || hasNul(req.dir)) throw invalid("dir must be an absolute path");
				const paths = req.paths ?? ["."];
				if (!Array.isArray(paths) || paths.length === 0 || paths.some((p) => typeof p !== "string" || !p || p.startsWith("-") || hasNul(p))) {
					throw invalid("paths must be a non-empty array of paths");
				}
				return startExec(
					{ argv: ["tar", "-c", "-f", "-", "-C", req.dir, "--", ...paths], user: req.user, timeoutMs: req.timeoutMs ?? 10 * 60_000 },
					ctx,
					{ unlimitedOutput: true },
				);
			}
			case "pty":
				return startPty(req, ctx);
			case "connect":
				return startConnect(req, ctx);
			case "ping":
				return oneShot(ctx, async () => ({
					ok: true,
					version: GUESTD_VERSION,
					pid: process.pid,
					uptimeSec: os.uptime(),
					loadavg: os.loadavg(),
					time: Date.now(),
					...memory(),
				}));
			case "sync":
				return oneShot(ctx, async () => {
					await cfg.syncDisks();
					return { ok: true };
				});
			case "trim":
				return oneShot(ctx, async () => {
					await cfg.trimMemory();
					const text = (() => {
						try {
							return fs.readFileSync("/proc/meminfo", "utf8");
						} catch {
							return "";
						}
					})();
					const free = Number(/^MemFree:\s+(\d+) kB/m.exec(text)?.[1]);
					return { ok: true, ...memory(), memFreeMiB: Number.isFinite(free) ? Math.floor(free / 1024) : Math.max(1, Math.floor(os.freemem() / 1048576)) };
				});
			case "setclock": {
				if (!Number.isFinite(req.unixMs) || req.unixMs < 1_000_000_000_000) throw invalid("unixMs must be a time in milliseconds");
				return oneShot(ctx, async () => {
					await cfg.setClock(req.unixMs);
					return { ok: true };
				});
			}
			case "shutdown":
				return oneShot(
					ctx,
					async () => {
						await cfg.syncDisks();
						return { ok: true };
					},
					() => setTimeout(() => Promise.resolve(cfg.powerOff()).catch(() => {}), 50),
				);
			default:
				throw invalid(`unknown operation ${String(req.op).slice(0, 40)}`);
		}
	}

	function oneShot(ctx, work, after) {
		work().then(
			(result) => {
				ctx.sendJson(FRAME.RESULT, result);
				ctx.end();
				after?.();
			},
			(error) => ctx.fail("internal", String(error?.message ?? error)),
		);
		return {
			stdin: () => true,
			onStdinDrain() {},
			stdinEnd() {},
			resize() {},
			kill() {},
			dispose() {},
		};
	}

	function startExec(req, ctx, { unlimitedOutput = false } = {}) {
		const { args, cwd, env, timeoutMs, user } = parseCommand(req);
		const cap = unlimitedOutput ? null : parseMaxOutput(req.maxOutputBytes);
		const target = resolveUser(user);
		const child = spawn("bash", ["-c", CD_WRAPPER, "guest-exec", cwd, ...args], {
			env: baseEnvironment(target, env),
			detached: true,
			stdio: ["pipe", "pipe", "pipe"],
			...spawnOwner(target),
		});

		let settled = false;
		let timedOut = false;
		let exitInfo = null;
		let termTimer = null;
		let killTimer = null;
		let graceTimer = null;
		const sinks = {
			stdout: { type: FRAME.STDOUT, size: 0, truncated: false },
			stderr: { type: FRAME.STDERR, size: 0, truncated: false },
		};

		const signalGroup = (signal) => {
			try {
				process.kill(-child.pid, signal);
			} catch {
				try {
					child.kill(signal);
				} catch {}
			}
		};
		const settle = (extra = {}) => {
			if (settled) return;
			settled = true;
			clearTimeout(termTimer);
			clearTimeout(killTimer);
			clearTimeout(graceTimer);
			const signal = exitInfo?.signal ?? null;
			const code = exitInfo?.code ?? null;
			const exitCode = timedOut ? null : code !== null ? code : signal ? 128 + (os.constants.signals[signal] ?? 0) : 1;
			ctx.sendJson(FRAME.EXIT, {
				exitCode,
				signal,
				timedOut,
				truncated: sinks.stdout.truncated || sinks.stderr.truncated,
				stdoutTruncated: sinks.stdout.truncated,
				stderrTruncated: sinks.stderr.truncated,
				...extra,
			});
			ctx.end();
		};

		const collect = (stream, sink) =>
			stream.on("data", (chunk) => {
				let kept = chunk;
				if (cap !== null) {
					const room = cap - sink.size;
					if (room <= 0) {
						sink.truncated = true;
						return;
					}
					if (chunk.length > room) {
						sink.truncated = true;
						kept = chunk.subarray(0, room);
					}
				}
				sink.size += kept.length;
				if (!ctx.sendChunked(sink.type, kept)) {
					stream.pause();
					ctx.onDrain(() => stream.resume());
				}
			});
		collect(child.stdout, sinks.stdout);
		collect(child.stderr, sinks.stderr);
		child.stdin.on("error", () => {});

		termTimer = setTimeout(() => {
			if (settled) return;
			timedOut = true;
			signalGroup("SIGTERM");
			killTimer = setTimeout(() => signalGroup("SIGKILL"), cfg.killAfterMs);
		}, timeoutMs);

		child.once("error", (error) => {
			if (settled) return;
			ctx.send(FRAME.STDERR, Buffer.from(`guest could not start the command (${error.code ?? error.message})`));
			exitInfo = { code: 127, signal: null };
			settle();
		});
		child.once("exit", (code, signal) => {
			exitInfo = { code, signal };
			// A background process can hold the pipes open after the command is gone: give
			// the output a moment to drain, then stop waiting for it.
			graceTimer = setTimeout(() => {
				child.stdout.destroy();
				child.stderr.destroy();
				settle();
			}, cfg.pipeGraceMs);
		});
		child.once("close", () => settle());

		return {
			stdin: (payload) => child.stdin.writable && child.stdin.write(payload),
			onStdinDrain: (callback) => child.stdin.once("drain", callback),
			stdinEnd: () => child.stdin.end(),
			resize() {},
			kill: (signal) => signalGroup(signal),
			dispose() {
				if (settled) return;
				signalGroup("SIGTERM");
				const hard = setTimeout(() => signalGroup("SIGKILL"), cfg.killAfterMs);
				hard.unref?.();
				child.once("close", () => clearTimeout(hard));
			},
		};
	}

	function startPty(req, ctx) {
		const { args, cwd, env, user } = parseCommand(req, { allowStdinTimeout: false });
		const cols = parseDimension(req.cols ?? 80, "cols");
		const rows = parseDimension(req.rows ?? 24, "rows");
		const target = resolveUser(user);
		const helper = spawn(cfg.python, ["-c", PTY_HELPER, String(cols), String(rows), cwd, ...args], {
			env: baseEnvironment(target, { TERM: "xterm-256color", ...env }),
			detached: true,
			stdio: ["pipe", "pipe", "pipe", "pipe"],
			...spawnOwner(target),
		});
		const control = helper.stdio[3];
		control.on("error", () => {});
		helper.stdin.on("error", () => {});
		let settled = false;
		let hardKill = null;

		const pump = (stream, type) =>
			stream.on("data", (chunk) => {
				if (!ctx.sendChunked(type, chunk)) {
					stream.pause();
					ctx.onDrain(() => stream.resume());
				}
			});
		pump(helper.stdout, FRAME.STDOUT);
		pump(helper.stderr, FRAME.STDERR);

		const settle = (exitCode) => {
			if (settled) return;
			settled = true;
			clearTimeout(hardKill);
			ctx.sendJson(FRAME.EXIT, {
				exitCode,
				signal: null,
				timedOut: false,
				truncated: false,
				stdoutTruncated: false,
				stderrTruncated: false,
			});
			ctx.end();
		};
		helper.once("error", (error) => {
			if (settled) return;
			ctx.fail("spawn", `terminal helper could not start (${error.code ?? error.message})`);
			settled = true;
		});
		helper.once("close", (code, signal) => settle(code ?? (signal ? 128 + (os.constants.signals[signal] ?? 0) : 1)));
		helper.once("spawn", () => ctx.sendJson(FRAME.READY, { ok: true }));

		const line = (text) => {
			if (control.writable) control.write(text);
		};
		return {
			stdin: (payload) => helper.stdin.writable && helper.stdin.write(payload),
			onStdinDrain: (callback) => helper.stdin.once("drain", callback),
			stdinEnd: () => helper.stdin.end(),
			resize: (c, r) => line(`resize ${c} ${r}\n`),
			kill: (signal) => line(`signal ${os.constants.signals[signal]}\n`),
			dispose() {
				if (settled) return;
				line(`signal ${os.constants.signals.SIGHUP}\n`);
				hardKill = setTimeout(() => {
					try {
						process.kill(-helper.pid, "SIGKILL");
					} catch {}
				}, cfg.killAfterMs);
				hardKill.unref?.();
			},
		};
	}

	function startConnect(req, ctx) {
		const port = req.port;
		if (!positiveInteger(port, 65535)) throw invalid("port must be an integer in [1, 65535]");
		const sock = net.connect({ host: "127.0.0.1", port });
		let connected = false;
		let finished = false;
		const pending = [];
		let wantEnd = false;
		const timer = setTimeout(() => sock.destroy(new Error("connect timed out")), LIMITS.connectMs);
		timer.unref?.();
		sock.setNoDelay(true);

		sock.once("connect", () => {
			clearTimeout(timer);
			connected = true;
			ctx.sendJson(FRAME.READY, { ok: true });
			for (const chunk of pending.splice(0)) sock.write(chunk);
			if (wantEnd) sock.end();
		});
		sock.on("data", (chunk) => {
			if (!ctx.sendChunked(FRAME.STDOUT, chunk)) {
				sock.pause();
				ctx.onDrain(() => sock.resume());
			}
		});
		sock.on("error", (error) => {
			clearTimeout(timer);
			if (finished) return;
			finished = true;
			if (!connected) ctx.fail("connect", `cannot reach 127.0.0.1:${port} (${error.code ?? error.message})`);
			else {
				ctx.sendJson(FRAME.EXIT, { exitCode: 1, signal: null, timedOut: false, truncated: false });
				ctx.end();
			}
		});
		sock.on("close", () => {
			clearTimeout(timer);
			if (finished) return;
			finished = true;
			ctx.sendJson(FRAME.EXIT, { exitCode: 0, signal: null, timedOut: false, truncated: false });
			ctx.end();
		});
		return {
			stdin(payload) {
				if (!connected) {
					pending.push(Buffer.from(payload));
					return true;
				}
				return sock.write(payload);
			},
			onStdinDrain: (callback) => sock.once("drain", callback),
			stdinEnd() {
				if (connected) sock.end();
				else wantEnd = true;
			},
			resize() {},
			kill: () => sock.destroy(),
			dispose: () => sock.destroy(),
		};
	}

	return {
		server: net.createServer(handleConnection),
		get sessions() {
			return active;
		},
		listen(path, mode = 0o600) {
			return new Promise((resolve, reject) => {
				try {
					fs.unlinkSync(path);
				} catch {}
				this.server.once("error", reject);
				this.server.listen(path, () => {
					this.server.off("error", reject);
					try {
						fs.chmodSync(path, mode);
					} catch {}
					resolve();
				});
			});
		},
		close() {
			for (const socket of sockets) socket.destroy();
			return new Promise((resolve) => this.server.close(() => resolve()));
		},
	};
}

function main(argv) {
	const option = (name, fallback) => {
		const at = argv.indexOf(name);
		return at >= 0 ? argv[at + 1] : fallback;
	};
	const path = option("--listen", "/run/guestd.sock");
	const guest = createGuestServer({ defaultUser: option("--default-user", undefined) });
	guest.listen(path, Number.parseInt(option("--mode", "600"), 8)).then(
		() => console.log(`guestd ${GUESTD_VERSION} listening on ${path}`),
		(error) => {
			console.error(`guestd cannot listen on ${path}: ${error.message}`);
			process.exit(1);
		},
	);
	for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => guest.close().then(() => process.exit(0)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
