/**
 * Reads agent sessions off the main process (worker thread): the readers are
 * synchronous and a large store or transcript takes seconds. The main process
 * ends this worker when its time budget runs out.
 */
import { parentPort, workerData } from "node:worker_threads";
import { buildImportedHistory } from "../../../../src/local-sessions/import-items.ts";
import { discoverTool } from "./agent-sessions.ts";
import type { SessionsJob } from "./agent-sessions-run.ts";

const job = workerData as SessionsJob;
try {
	parentPort?.postMessage(
		job.kind === "list"
			? discoverTool(job.home, job.tool)
			: buildImportedHistory(job.ref, { home: job.home }),
	);
} catch (error) {
	// The class only: a message can carry a path or a line of a transcript.
	parentPort?.postMessage({
		failed: error instanceof Error ? error.name : "Error",
	});
}
