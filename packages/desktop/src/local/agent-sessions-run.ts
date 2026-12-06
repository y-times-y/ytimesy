/**
 * Runs one agent-sessions job (list one agent's store, or read one session)
 * in a worker thread with a time budget: the app never blocks on a slow store.
 * Kept apart from agent-sessions.ts so that file stays free of worker threads
 * and testable with fixtures.
 */
import { Worker } from "node:worker_threads";
import type { ImportedHistory } from "../../../../src/local-sessions/import-items.ts";
import type { AgentTool } from "../../../../src/local-sessions/index.ts";
import type { SessionRef } from "../../../../src/local-sessions/types.ts";
import type { ToolDiscovery } from "./agent-sessions.ts";

export const AGENT_DISCOVERY_BUDGET_MS = 12_000;
export const AGENT_READ_BUDGET_MS = 60_000;

export type SessionsJob =
	| { readonly kind: "list"; readonly home: string; readonly tool: AgentTool }
	| { readonly kind: "read"; readonly home: string; readonly ref: SessionRef };

function runJob<T>(file: string, job: SessionsJob, budgetMs: number) {
	return new Promise<T>((resolve, reject) => {
		const worker = new Worker(file, { workerData: job });
		let settled = false;
		const finish = (run: () => void) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			void worker.terminate();
			run();
		};
		const timer = setTimeout(
			() => finish(() => reject(new Error("timeout"))),
			budgetMs,
		);
		worker.once("message", (value: { error?: string } & T) =>
			finish(() =>
				value && typeof value === "object" && "failed" in value
					? reject(new Error(String((value as { failed: unknown }).failed)))
					: resolve(value),
			),
		);
		worker.once("error", (error) => finish(() => reject(error)));
		worker.once("exit", (code) =>
			finish(() => reject(new Error(`reader stopped (exit ${code})`))),
		);
	});
}

export function discoverInWorker(input: {
	readonly file: string;
	readonly home: string;
	readonly tool: AgentTool;
	readonly budgetMs?: number;
}) {
	return runJob<ToolDiscovery>(
		input.file,
		{ kind: "list", home: input.home, tool: input.tool },
		input.budgetMs ?? AGENT_DISCOVERY_BUDGET_MS,
	);
}

export function readInWorker(input: {
	readonly file: string;
	readonly home: string;
	readonly ref: SessionRef;
	readonly budgetMs?: number;
}) {
	return runJob<ImportedHistory>(
		input.file,
		{ kind: "read", home: input.home, ref: input.ref },
		input.budgetMs ?? AGENT_READ_BUDGET_MS,
	);
}
