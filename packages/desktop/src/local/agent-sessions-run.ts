/**
 * Runs one agent's discovery in a worker thread with a time budget (the app
 * never blocks on a slow store). Kept apart from agent-sessions.ts so that file
 * stays free of worker threads and testable with fixtures.
 */
import { Worker } from "node:worker_threads";
import type { AgentTool } from "../../../../src/local-sessions/index.ts";
import type { ToolDiscovery } from "./agent-sessions.ts";

export const AGENT_DISCOVERY_BUDGET_MS = 12_000;

export function discoverInWorker(input: {
	readonly file: string;
	readonly home: string;
	readonly tool: AgentTool;
	readonly budgetMs?: number;
}) {
	return new Promise<ToolDiscovery>((resolve, reject) => {
		const worker = new Worker(input.file, {
			workerData: { home: input.home, tool: input.tool },
		});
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
			input.budgetMs ?? AGENT_DISCOVERY_BUDGET_MS,
		);
		worker.once("message", (value: ToolDiscovery) =>
			finish(() => resolve(value)),
		);
		worker.once("error", (error) => finish(() => reject(error)));
		worker.once("exit", (code) =>
			finish(() => reject(new Error(`reader stopped (exit ${code})`))),
		);
	});
}
