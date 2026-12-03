/**
 * Runs one local request off the main process: reading every agent's
 * sessions and pushing with git are synchronous and can take seconds, and
 * the main process must keep answering the window meanwhile. One worker per
 * request; what it did is kept on disk by the CLI (resumable by code).
 */
import { parentPort, workerData } from "node:worker_threads";
import type {
	HandoffRequest,
	HandoffResult,
	LocalSessionList,
} from "../../../../src/domain/desktop-bridge.ts";
import { listLocalSessions, processContext, runHandoff } from "./handoff.ts";

export type WorkerJob = {
	readonly api: string;
	readonly version: string;
} & (
	| { readonly kind: "list" }
	| {
			readonly kind: "plan" | "run" | "cancel";
			readonly request: HandoffRequest;
	  }
);

export type WorkerMessage =
	| { readonly type: "progress"; readonly line: string }
	| {
			readonly type: "result";
			readonly result: LocalSessionList | HandoffResult;
	  }
	| { readonly type: "failed"; readonly error: string };

async function work(job: WorkerJob) {
	const context = processContext(job.api, job.version);
	if (job.kind === "list") return listLocalSessions(context);
	return runHandoff(context, job.request, job.kind, (line) =>
		parentPort?.postMessage({
			type: "progress",
			line,
		} satisfies WorkerMessage),
	);
}

work(workerData as WorkerJob).then(
	(result) =>
		parentPort?.postMessage({ type: "result", result } satisfies WorkerMessage),
	(error: unknown) =>
		parentPort?.postMessage({
			type: "failed",
			error: error instanceof Error ? error.message : String(error),
		} satisfies WorkerMessage),
);
