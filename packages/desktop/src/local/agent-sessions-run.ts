/**
 * Runs one agent-sessions job (list one agent's store, or read one session)
 * in a reader process with a time budget: the app never blocks on a slow store.
 * Kept apart from agent-sessions.ts so that file stays free of worker threads
 * and testable with fixtures.
 */
import type { ImportedHistory } from "../../../../src/local-sessions/import-items.ts";
import type { AgentTool } from "../../../../src/local-sessions/index.ts";
import type { SessionRef } from "../../../../src/local-sessions/types.ts";
import type { ToolDiscovery } from "./agent-sessions.ts";

export const AGENT_DISCOVERY_BUDGET_MS = 12_000;
export const AGENT_READ_BUDGET_MS = 60_000;

export type SessionsJob = (
	| { readonly kind: "list"; readonly home: string; readonly tool: AgentTool }
	| { readonly kind: "read"; readonly home: string; readonly ref: SessionRef }
) & {
	/** Set by the pool: the reader answers with the same id and takes the next job. */
	readonly jobId?: number;
};

/** One reader process, however it is started (a utility process in the app, a fake in tests). */
export type JobProcess = {
	send(job: SessionsJob): void;
	onMessage(handler: (value: unknown) => void): void;
	onError(handler: (error: Error) => void): void;
	onExit(handler: (code: number | null) => void): void;
	kill(): void;
};

/**
 * A reader process of its own, not a worker thread: a store of several GB (a
 * Cursor store was 7 GB) makes the reader peak at hundreds of MB, and the
 * memory of a thread stays in the app's own process after it ends. A separate
 * process returns all of it to the system when it is ended.
 */
export function startUtilityReader(file: string): JobProcess {
	// Loaded here so the module stays importable (and testable) without Electron.
	const { utilityProcess } = require("electron") as typeof import("electron");
	const child = utilityProcess.fork(file, [], {
		serviceName: "ytimesy-session-reader",
		stdio: "ignore",
	});
	return {
		send: (job) => child.postMessage(job),
		onMessage: (handler) => child.on("message", handler),
		onError: (handler) =>
			child.on("error", (_type, location) => handler(new Error(location))),
		onExit: (handler) => child.on("exit", handler),
		kill: () => void child.kill(),
	};
}

/**
 * One reader process started ahead of the read it will serve (a utility
 * process takes a few hundred milliseconds to come up): the next read takes it
 * and finds it ready. One at a time, ended when nobody asks within `keepMs`.
 */
export function createSpareReader(launch: () => JobProcess, keepMs = 90_000) {
	let spare: {
		process: JobProcess;
		timer: ReturnType<typeof setTimeout>;
	} | null = null;
	return {
		prewarm() {
			if (spare) return;
			let process: JobProcess;
			try {
				process = launch();
			} catch {
				return;
			}
			const timer = setTimeout(() => {
				if (spare?.process !== process) return;
				spare = null;
				process.kill();
			}, keepMs);
			timer.unref?.();
			process.onExit(() => {
				if (spare?.process !== process) return;
				clearTimeout(timer);
				spare = null;
			});
			spare = { process, timer };
		},
		/** The spare process, else a new one. */
		take(): JobProcess {
			if (!spare) return launch();
			const held = spare;
			spare = null;
			clearTimeout(held.timer);
			return held.process;
		},
	};
}

export function runJob<T>(
	launch: () => JobProcess,
	job: SessionsJob,
	budgetMs: number,
) {
	return new Promise<T>((resolve, reject) => {
		let settled = false;
		let process: JobProcess | undefined;
		const finish = (run: () => void) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			process?.kill();
			run();
		};
		const timer = setTimeout(
			() => finish(() => reject(new Error("timeout"))),
			budgetMs,
		);
		try {
			process = launch();
		} catch (error) {
			finish(() => reject(error));
			return;
		}
		process.onMessage((value) =>
			finish(() =>
				value && typeof value === "object" && "failed" in value
					? reject(new Error(String((value as { failed: unknown }).failed)))
					: resolve(value as T),
			),
		);
		process.onError((error) => finish(() => reject(error)));
		process.onExit((code) =>
			finish(() => reject(new Error(`reader stopped (exit ${code})`))),
		);
		process.send(job);
	});
}

export function discoverInWorker(input: {
	readonly file: string;
	readonly home: string;
	readonly tool: AgentTool;
	readonly budgetMs?: number;
}) {
	return runJob<ToolDiscovery>(
		() => startUtilityReader(input.file),
		{ kind: "list", home: input.home, tool: input.tool },
		input.budgetMs ?? AGENT_DISCOVERY_BUDGET_MS,
	);
}

export function readInWorker(input: {
	readonly file: string;
	readonly home: string;
	readonly ref: SessionRef;
	readonly budgetMs?: number;
	/** A reader started ahead (createSpareReader), else one is started now. */
	readonly launch?: () => JobProcess;
}) {
	return runJob<ImportedHistory>(
		input.launch ?? (() => startUtilityReader(input.file)),
		{ kind: "read", home: input.home, ref: input.ref },
		input.budgetMs ?? AGENT_READ_BUDGET_MS,
	);
}
