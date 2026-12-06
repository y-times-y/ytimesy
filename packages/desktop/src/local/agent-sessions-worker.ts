/**
 * Reads agent sessions off the main process, in a utility process of its own
 * (agent-sessions-run.ts): the readers are synchronous and a large store or
 * transcript takes seconds and, for a multi-GB Cursor store, hundreds of MB.
 * The main process ends this process when its time budget runs out, and after
 * every job, so the memory goes back to the system.
 */
import { buildImportedHistory } from "../../../../src/local-sessions/import-items.ts";
import { discoverTool } from "./agent-sessions.ts";
import type { SessionsJob } from "./agent-sessions-run.ts";

type ParentPort = {
	once(event: "message", handler: (event: { data: unknown }) => void): void;
	postMessage(value: unknown): void;
};
const parentPort = (process as unknown as { parentPort?: ParentPort })
	.parentPort;

parentPort?.once("message", (event) => {
	const job = event.data as SessionsJob;
	try {
		parentPort.postMessage(
			job.kind === "list"
				? discoverTool(job.home, job.tool)
				: buildImportedHistory(job.ref, { home: job.home }),
		);
	} catch (error) {
		// The class only: a message can carry a path or a line of a transcript.
		parentPort.postMessage({
			failed: error instanceof Error ? error.name : "Error",
		});
	}
});
