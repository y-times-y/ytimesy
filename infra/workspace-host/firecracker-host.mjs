// The real things the Firecracker backend is built on, each behind a seam the tests replace
// (firecracker-world.mjs): running a command, starting the VMM detached, talking to its API socket,
// reading /proc, and telling whether a process is alive. Nothing here knows about workspaces.
import { spawn } from "node:child_process";
import { closeSync, openSync, statfsSync } from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import { MAX_OUTPUT_BYTES } from "./workspace-common.mjs";

export { statfsSync };

/** The subset of fs/promises the backend uses. */
export const realFs = {
	mkdir: fsp.mkdir,
	rm: fsp.rm,
	readFile: fsp.readFile,
	writeFile: fsp.writeFile,
	readdir: fsp.readdir,
	stat: fsp.stat,
	rename: fsp.rename,
	link: fsp.link,
};

const hostEnvironment = () => ({ PATH: process.env.PATH ?? "/usr/sbin:/usr/bin:/sbin:/bin", HOME: process.env.HOME ?? "/root", LANG: "C" });

/**
 * Runs `command` with an argv array (never a shell). Answers {stdout, stderr, exitCode} like the docker CLI
 * wrapper does; a command that cannot start is exit 127 (the backend turns that into a 503).
 */
export function commandRunner() {
	return (command, args, { input, timeoutMs = 10 * 60_000, maxOutput = MAX_OUTPUT_BYTES } = {}) =>
		new Promise((resolve) => {
			const child = spawn(command, args, { shell: false, env: hostEnvironment(), stdio: ["pipe", "pipe", "pipe"] });
			const sink = () => ({ chunks: [], size: 0 });
			const out = sink();
			const err = sink();
			const take = (target) => (chunk) => {
				if (target.size >= maxOutput) return;
				target.chunks.push(chunk);
				target.size += chunk.length;
			};
			child.stdout.on("data", take(out));
			child.stderr.on("data", take(err));
			const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
			const finish = (exitCode, failure) => {
				clearTimeout(timer);
				resolve({ stdout: Buffer.concat(out.chunks), stderr: failure ? Buffer.from(failure) : Buffer.concat(err.chunks), exitCode });
			};
			child.once("error", (error) => finish(127, `${command} could not start (${error.code ?? error.message})`));
			child.once("close", (code) => finish(code ?? 1));
			child.stdin.on("error", () => {});
			child.stdin.end(input ?? Buffer.alloc(0));
		});
}

/**
 * Starts the VMM (or the jailer) detached: its output goes to `logPath`, and it keeps running if this agent
 * restarts (the next agent finds it again from its pid). Answers {pid}.
 */
export function spawnVmProcess(command, args, { logPath } = {}) {
	const log = openSync(logPath, "a");
	try {
		const child = spawn(command, args, { shell: false, env: hostEnvironment(), detached: true, stdio: ["ignore", log, log] });
		child.on("error", () => {});
		child.unref();
		if (!child.pid) throw new Error(`${command} could not start`);
		return { pid: child.pid };
	} finally {
		closeSync(log);
	}
}

/** One call to Firecracker's API over its unix socket. Answers {status, body} (body parsed when it is JSON). */
/** How long a connection whose caller gave up stays open for the VMM's late reply (then it is closed whatever happens). */
export const LATE_REPLY_MS = 120_000;

/**
 * One call to Firecracker's API. When the answer is late the caller gets a timeout error, but the connection stays open for
 * the reply: Firecracker writes its answer to the socket and is killed by SIGPIPE ("Received signal 13") when the client
 * has already closed it, so closing on a timeout (a VM whose vCPUs were starved for seconds) took the VM down.
 */
export function firecrackerApi(socketPath, method, path, body, { timeoutMs = 10_000, lateReplyMs = LATE_REPLY_MS } = {}) {
	return new Promise((resolve, reject) => {
		let settled = false;
		let lateTimer;
		const finish = (action, value) => {
			if (settled) return;
			settled = true;
			action(value);
		};
		const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
		const request = http.request(
			{ socketPath, method, path, headers: { Accept: "application/json", ...(payload ? { "Content-Type": "application/json", "Content-Length": payload.length } : {}) } },
			(response) => {
				const chunks = [];
				response.on("data", (chunk) => chunks.push(chunk));
				response.on("end", () => {
					clearTimeout(timer);
					clearTimeout(lateTimer);
					const text = Buffer.concat(chunks).toString("utf8");
					let parsed = null;
					try {
						parsed = text ? JSON.parse(text) : null;
					} catch {
						parsed = text;
					}
					finish(resolve, { status: response.statusCode ?? 0, body: parsed });
				});
			},
		);
		const timer = setTimeout(() => {
			finish(reject, new Error(`Firecracker API ${method} ${path} timed out`));
			// Not destroyed here: the late reply is read and dropped, and the connection closes after it (or after lateReplyMs).
			lateTimer = setTimeout(() => request.destroy(), lateReplyMs);
			lateTimer.unref?.();
		}, timeoutMs);
		request.on("error", (error) => {
			clearTimeout(timer);
			clearTimeout(lateTimer);
			finish(reject, error);
		});
		request.end(payload);
	});
}

export function pidAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code === "EPERM";
	}
}

export function killPid(pid, signal = "SIGKILL") {
	// Never 0 or negative: those name process groups.
	if (!Number.isInteger(pid) || pid <= 0) return;
	try {
		process.kill(pid, signal);
	} catch {
		// already gone
	}
}

export const readProc = (path) => fsp.readFile(path, "utf8");

/** `tar` of a host directory's contents as a readable stream (for copying the repository mirror in). */
export function spawnTarStream(hostPath) {
	const child = spawn("tar", ["-C", hostPath, "-cf", "-", "."], { shell: false, env: hostEnvironment(), stdio: ["ignore", "pipe", "ignore"] });
	child.on("error", () => {});
	return child.stdout;
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
