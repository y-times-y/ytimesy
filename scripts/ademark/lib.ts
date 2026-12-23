// Helpers for the ADEMark-style measurements: launching the packaged app,
// a small raw-CDP client (real input events, in-page timing), the app's
// process tree, macOS physical footprint and CPU time, and statistics.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
	closeSync,
	cpSync,
	existsSync,
	mkdirSync,
	openSync,
	rmSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";

export const now = () => Number(process.hrtime.bigint()) / 1e6;

export function stats(values: number[]) {
	const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
	if (v.length === 0)
		return { n: 0, median: NaN, min: NaN, max: NaN, p95: NaN };
	const q = (p: number) =>
		v[Math.min(v.length - 1, Math.floor(p * v.length))] as number;
	const median =
		v.length % 2
			? (v[(v.length - 1) / 2] as number)
			: ((v[v.length / 2 - 1] as number) + (v[v.length / 2] as number)) / 2;
	return {
		n: v.length,
		median,
		min: v[0] as number,
		max: v[v.length - 1] as number,
		p95: q(0.95),
	};
}

// ---- process tree, footprint, CPU -------------------------------------------
export function processTable() {
	const text = execFileSync("ps", ["-axo", "pid=,ppid=,command="], {
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	});
	return text
		.split("\n")
		.map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
		.filter((m): m is RegExpMatchArray => Boolean(m))
		.map((m) => ({
			pid: Number(m[1]),
			ppid: Number(m[2]),
			command: m[3] as string,
		}));
}
export function tree(rootPid: number) {
	const table = processTable();
	const found = new Set([rootPid]);
	let grew = true;
	while (grew) {
		grew = false;
		for (const p of table)
			if (found.has(p.ppid) && !found.has(p.pid)) {
				found.add(p.pid);
				grew = true;
			}
	}
	return table.filter((p) => found.has(p.pid));
}
export function kindOf(command: string) {
	if (/--type=renderer/.test(command)) return "renderer";
	if (/--type=gpu-process/.test(command)) return "gpu";
	if (/--type=utility/.test(command)) return "utility";
	if (/--type=zygote/.test(command)) return "zygote";
	if (
		/Contents\/MacOS\/(ytimesy|Electron)( |$)/.test(command) &&
		!/--type=/.test(command)
	)
		return "main";
	if (/claude/.test(command)) return "claude-cli";
	return "other";
}
const MB = 1024 * 1024;
function parseBytes(text: string) {
	const m = text.trim().match(/^([\d.]+)\s*([KMG]?B)/i);
	if (!m) return NaN;
	const n = Number(m[1]);
	const u = (m[2] as string).toUpperCase();
	return u === "GB"
		? n * 1024 * MB
		: u === "MB"
			? n * MB
			: u === "KB"
				? n * 1024
				: n;
}
/** Sum of phys_footprint over the app's process tree, in MB, by process kind. */
export function footprint(rootPid: number) {
	const procs = tree(rootPid);
	const by: Record<string, number> = {};
	let total = 0;
	const each: { pid: number; kind: string; mb: number }[] = [];
	for (const p of procs) {
		let mb = NaN;
		try {
			const text = execFileSync(
				"footprint",
				["-p", String(p.pid), "--noCategories"],
				{ encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
			);
			const line = text.split("\n").find((l) => /Footprint:/.test(l));
			const m = line?.match(/Footprint:\s+([\d.]+\s*[KMG]?B)/i);
			if (m) mb = parseBytes(m[1] as string) / MB;
		} catch {
			// the process ended between ps and footprint
		}
		if (!Number.isFinite(mb)) continue;
		const kind = kindOf(p.command);
		by[kind] = (by[kind] ?? 0) + mb;
		total += mb;
		each.push({ pid: p.pid, kind, mb });
	}
	return { total, by, each };
}
/** CPU seconds (user+system) used so far by every process of the tree, incl. exited children: use the live set. */
export function cpuSeconds(rootPid: number) {
	const pids = tree(rootPid).map((p) => p.pid);
	if (pids.length === 0) return 0;
	const text = execFileSync("ps", ["-o", "pid=,time=", "-p", pids.join(",")], {
		encoding: "utf8",
	});
	let total = 0;
	for (const line of text.split("\n")) {
		const m = line.trim().match(/^(\d+)\s+(?:(\d+):)?(\d+):([\d.]+)$/);
		if (!m) continue;
		total += Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4]);
	}
	return total;
}

// ---- CDP ---------------------------------------------------------------------
/** The page did not answer a debugger call in time: its thread, or the app's, is stuck. */
export class CdpNoAnswer extends Error {}
/** How long one call may take. No page answers later than this unless it is stuck. */
const CALL_MS = 45_000;

export class Cdp {
	private id = 0;
	private waiting = new Map<
		number,
		{
			resolve: (v: any) => void;
			reject: (e: Error) => void;
			what: string;
			since: number;
		}
	>();
	private handlers = new Map<string, ((p: any) => void)[]>();
	/** Set when the other side went away (the app quit or crashed), not when `close()` was called here. */
	private lost: Error | null = null;
	private closedHere = false;
	private constructor(private ws: WebSocket) {
		// Without this every call to an app that crashed waits for ever, and the
		// journey says "timed out" instead of what happened.
		ws.on("close", () => {
			if (this.closedHere) return;
			this.lost = new Error(
				"The page's debugger connection closed: the app quit or crashed.",
			);
			for (const w of this.waiting.values()) w.reject(this.lost);
			this.waiting.clear();
		});
		ws.on("message", (data) => {
			const m = JSON.parse(String(data));
			if (m.id && this.waiting.has(m.id)) {
				const w = this.waiting.get(m.id)!;
				this.waiting.delete(m.id);
				if (m.error) w.reject(new Error(m.error.message));
				else w.resolve(m.result);
			} else if (m.method)
				for (const h of this.handlers.get(m.method) ?? []) h(m.params);
		});
	}
	static async connect(url: string, timeoutMs = 20_000) {
		const ws = new WebSocket(url, {
			perMessageDeflate: false,
			handshakeTimeout: timeoutMs,
		});
		await new Promise<void>((resolve, reject) => {
			ws.once("open", () => resolve());
			ws.once("error", (error) =>
				reject(
					new Error(
						`The page's debugger did not open in ${timeoutMs / 1000} s: ${error.message}`,
					),
				),
			);
		});
		return new Cdp(ws);
	}
	/** The calls still waiting for the page, oldest first: what a hang waits for. */
	unanswered() {
		return [...this.waiting.values()].map(
			(w) => `${w.what} (${((now() - w.since) / 1000).toFixed(1)} s)`,
		);
	}
	/** `sessionId`: a target attached with Target.attachToTarget({ flatten: true }), e.g. a frame in its own process. */
	send<T = any>(
		method: string,
		params: object = {},
		sessionId?: string,
		timeoutMs = CALL_MS,
	): Promise<T> {
		if (this.lost) return Promise.reject(this.lost);
		const id = ++this.id;
		const { expression } = params as { expression?: string };
		const what = expression
			? `${method} ${expression.replace(/\s+/g, " ").slice(0, 160)}`
			: method;
		let timer: NodeJS.Timeout | undefined;
		const answer = new Promise<T>((resolve, reject) => {
			this.waiting.set(id, { resolve, reject, what, since: now() });
			timer = setTimeout(() => {
				this.waiting.delete(id);
				reject(
					new CdpNoAnswer(
						`The page did not answer in ${timeoutMs / 1000} s: ${what}`,
					),
				);
			}, timeoutMs);
			this.ws.send(
				JSON.stringify({
					id,
					method,
					params,
					...(sessionId ? { sessionId } : {}),
				}),
			);
		});
		// A call nobody waits for any more is no unhandled rejection.
		answer.catch(() => undefined).finally(() => clearTimeout(timer));
		return answer;
	}
	on(method: string, handler: (p: any) => void) {
		this.handlers.set(method, [...(this.handlers.get(method) ?? []), handler]);
	}
	async eval<T = any>(
		expression: string,
		awaitPromise = true,
		timeoutMs = CALL_MS,
	): Promise<T> {
		const r = await this.send(
			"Runtime.evaluate",
			{ expression, awaitPromise, returnByValue: true },
			undefined,
			timeoutMs,
		);
		if (r.exceptionDetails)
			throw new Error(
				`eval: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`,
			);
		return r.result.value as T;
	}
	/** A real key (keyDown with text, then keyUp) through Chromium's input pipeline. */
	async key(
		text: string,
		extra: {
			modifiers?: number;
			code?: string;
			key?: string;
			vk?: number;
		} = {},
	) {
		const base = {
			modifiers: extra.modifiers ?? 0,
			key: extra.key ?? text,
			code: extra.code ?? "",
			windowsVirtualKeyCode: extra.vk ?? text.toUpperCase().charCodeAt(0),
		};
		await this.send("Input.dispatchKeyEvent", {
			type: text.length === 1 && !extra.modifiers ? "keyDown" : "rawKeyDown",
			...base,
			...(text.length === 1 && !extra.modifiers ? { text } : {}),
		});
		await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
	}
	close() {
		this.closedHere = true;
		this.lost ??= new Error("The page's debugger was closed by this script.");
		for (const w of this.waiting.values()) w.reject(this.lost);
		this.waiting.clear();
		this.ws.close();
	}
}

/** Debug port -> pid of the app instance this script started (never attach to anything else). */
export const ownPorts = new Map<number, number>();
function listensOn(port: number, pid: number) {
	try {
		const out = execFileSync(
			"lsof",
			["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"],
			{ encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
		);
		return out
			.split("\n")
			.map((x) => x.trim())
			.includes(String(pid));
	} catch {
		return false;
	}
}
export async function pageTarget(
	port: number,
	timeoutMs = 60_000,
	match: (u: string) => boolean = () => true,
) {
	const end = Date.now() + timeoutMs;
	const pid = ownPorts.get(port);
	if (!pid)
		throw new Error(
			`port ${port} was not started by this script: refusing to attach`,
		);
	let verified = false;
	let last = "the app never listened on its debugging port";
	while (Date.now() < end) {
		try {
			if (!verified) {
				if (!listensOn(port, pid)) {
					await delay(20);
					continue;
				}
				verified = true;
				last = "the app listed no page of ours";
			}
			const list = (await (
				await fetch(`http://127.0.0.1:${port}/json`, {
					signal: AbortSignal.timeout(
						Math.min(10_000, Math.max(1, end - Date.now())),
					),
				})
			).json()) as {
				type: string;
				url: string;
				webSocketDebuggerUrl: string;
			}[];
			const t = list.find((x) => x.type === "page" && match(x.url));
			if (t) return t;
			last = `the app listed no page of ours: ${list.map((x) => `${x.type} ${x.url.slice(0, 120)}`).join(", ") || "none"}`;
		} catch (error) {
			// Not listening yet, or its main process is stuck (it answers /json itself).
			if ((error as Error).name === "TimeoutError")
				last = "the app's main process did not answer /json";
		}
		await delay(5);
	}
	throw new Error(`no page target in ${timeoutMs / 1000} s: ${last}`);
}

// ---- the packaged app ---------------------------------------------------------
export const APP =
	process.env.ADEMARK_APP ??
	join(
		import.meta.dirname,
		"../../packages/desktop/release/mac-arm64/ytimesy.app/Contents/MacOS/ytimesy",
	);
/**
 * ADEMARK_APP=<electron binary> with ADEMARK_APP_DIR=<packages/desktop>: run
 * the unpackaged desktop (development hooks on) instead of the packaged app.
 */
const APP_DIR_ARGS = process.env.ADEMARK_APP_DIR
	? [process.env.ADEMARK_APP_DIR]
	: [];

/** Every app instance this script started: killed when the script ends, however it ends. */
const liveApps = new Set<ChildProcess>();
process.on("exit", () => {
	for (const child of liveApps) child.kill("SIGKILL");
});
export type Launched = {
	child: ChildProcess;
	pid: number;
	port: number;
	spawnedAt: number;
	quit: () => Promise<void>;
	kill: () => void;
	/** Resolves once the app's main process has ended. */
	closed: Promise<void>;
};
export function launch(input: {
	profile: string;
	origin: string;
	port: number;
	home: string;
	modelUrl?: string;
	extraEnv?: Record<string, string>;
	extraArgs?: string[];
	/** The executable (default ADEMARK_APP) and, for the unpackaged app, its folder (default ADEMARK_APP_DIR). */
	app?: string;
	appDir?: string;
	/** The app's own output goes to the end of this file. */
	logFile?: string;
}): Launched {
	const spawnedAt = now();
	const log = input.logFile ? openSync(input.logFile, "a") : null;
	const child = spawn(
		input.app ?? APP,
		[
			...(input.appDir ? [input.appDir] : input.app ? [] : APP_DIR_ARGS),
			`--app-url=${input.origin}`,
			`--user-data-dir=${input.profile}`,
			`--remote-debugging-port=${input.port}`,
			// The mock keychain, set here because the packaged app ignores its dev env hook:
			// no macOS Keychain prompt. Cookies and keys are then not OS-protected.
			"--use-mock-keychain",
			...(input.extraArgs ?? []),
			// ADEMARK_EXTRA_ARGS: more app arguments (e.g. `-NSAppSleepDisabled YES` keeps macOS from napping a hidden app on a loaded machine).
			...(process.env.ADEMARK_EXTRA_ARGS?.split(" ").filter(Boolean) ?? []),
		],
		{
			stdio: process.env.APPLOG
				? "inherit"
				: log !== null
					? ["ignore", log, log]
					: "ignore",
			env: {
				...process.env,
				HOME: input.home,
				// No window, no dock icon, no focus (dev-hooks.ts; ignored by a packaged app). ADEMARK_SHOW=1 shows it.
				...(process.env.ADEMARK_SHOW ? {} : { YTIMESY_DEV_HIDE_WINDOW: "1" }),
				// Never a native box on the owner's screen: the recovery key is answered from a file in the run's own profile.
				YTIMESY_DEV_AUTO_RECOVERY_FILE: join(input.profile, "recovery-key.txt"),
				YTIMESY_DEV_AUTO_CONFIRM: "1",
				...(input.modelUrl
					? { YTIMESY_LOCAL_MODEL_BASE_URL: input.modelUrl }
					: {}),
				...input.extraEnv,
			},
		},
	);
	if (log !== null) closeSync(log);
	const pid = child.pid as number;
	ownPorts.set(input.port, pid);
	liveApps.add(child);
	child.once("close", () => liveApps.delete(child));
	const closed = new Promise<void>((r) => child.once("close", () => r()));
	return {
		child,
		pid,
		port: input.port,
		spawnedAt,
		quit: async () => {
			// A normal quit: ask the app to quit through its own menu role (SIGTERM is
			// handled by Electron as a normal before-quit path).
			child.kill("SIGTERM");
			await Promise.race([closed, delay(15_000)]);
			if (child.exitCode === null) child.kill("SIGKILL");
		},
		kill: () => child.kill("SIGKILL"),
		closed,
	};
}

/** Drop Chromium's HTTP, code and GPU caches: the app starts with nothing cached by itself. */
export function clearAppCaches(profile: string) {
	for (const dir of [
		"Cache",
		"Code Cache",
		"GPUCache",
		"DawnGraphiteCache",
		"DawnWebGPUCache",
		"Shared Dictionary",
		"Service Worker/CacheStorage",
	])
		rmSync(join(profile, dir), { recursive: true, force: true });
}
export function copyProfile(from: string, to: string) {
	rmSync(to, { recursive: true, force: true });
	mkdirSync(join(to, ".."), { recursive: true });
	cpSync(from, to, { recursive: true });
}
export const exists = existsSync;

export const COMPOSER = `(() => { const t = document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], [contenteditable="true"][aria-label]'); return t; })()`;
