/**
 * Reads agent sessions off the main process, in a utility process of its own
 * (agent-sessions-run.ts): the readers are synchronous and a large store or
 * transcript takes seconds and, for a multi-GB Cursor store, hundreds of MB.
 * The main process ends this process when its time budget runs out, after every
 * one-off job, and after a number of pooled jobs, so the memory goes back to
 * the system. A job that carries a `jobId` (the pool's) is answered with the
 * same id, and the process takes the next job; one without is answered raw.
 */
import { buildImportedHistory } from "../../../../src/local-sessions/import-items.ts";
import { discoverTool } from "./agent-sessions.ts";
import type { SessionsJob } from "./agent-sessions-run.ts";

type ParentPort = {
	on(event: "message", handler: (event: { data: unknown }) => void): void;
	postMessage(value: unknown): void;
};
const parentPort = (process as unknown as { parentPort?: ParentPort })
	.parentPort;

parentPort?.on("message", (event) => {
	const job = event.data as SessionsJob;
	const reply = (value: unknown, failed?: string) =>
		parentPort.postMessage(
			job.jobId === undefined
				? failed === undefined
					? value
					: { failed }
				: failed === undefined
					? { jobId: job.jobId, value }
					: { jobId: job.jobId, failed },
		);
	try {
		reply(
			job.kind === "list"
				? discoverTool(job.home, job.tool)
				: buildImportedHistory(job.ref, { home: job.home }),
		);
	} catch (error) {
		// The class only: a message can carry a path or a line of a transcript.
		reply(undefined, error instanceof Error ? error.name : "Error");
	}
});
