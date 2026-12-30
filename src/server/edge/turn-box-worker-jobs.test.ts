import { expect, it, vi } from "vitest";

/**
 * A turn server reports over a socket, and a socket's message runs outside the
 * request that opened it: a job started there had no invocation to run in and
 * waited for the minute's cron, so a finished subagent reached its main agent
 * up to a minute late (27 s seen, 2026-12-30).
 */
const seen = vi.hoisted(() => ({
	host: undefined as unknown,
	contexts: [] as unknown[],
}));
vi.mock("./background-jobs", async () => {
	const { jobExecutionContext } = await import("./background-job-context");
	return {
		admitQueuedTurns: async () => {},
		startBackgroundJob: async () => {
			seen.contexts.push(jobExecutionContext());
			return "queued";
		},
	};
});
vi.mock("./turn-box-host", () => ({
	routeTurnBoxHost: (_request: Request, host: unknown) => {
		seen.host = host;
		return new Response(null);
	},
}));
vi.mock("./turn-box-socket", () => ({ turnBoxWorkerSocketPair: () => ({}) }));
vi.mock("./durable-object-location", () => ({
	durableObjectLocation: () => ({}),
}));

import { dispatchBackgroundJob } from "../adapters/background-job-dispatch";
import { withJobExecutionContext } from "./background-job-context";
import type { TurnBoxHost } from "./turn-box-host";
import { routeTurnBoxWorker } from "./turn-box-worker";

it("a job started by a turn server's socket message runs at once, in the invocation that holds the socket", async () => {
	const ctx = { waitUntil: vi.fn() };
	const env = {
		HYPERDRIVE: { connectionString: "postgres://unused@127.0.0.1:1/unused" },
	};
	await withJobExecutionContext(ctx, () =>
		routeTurnBoxWorker(new Request("https://edge.test/box"), env as never),
	);
	const host = seen.host as TurnBoxHost;
	const job = {
		id: "0b6ff3a0-7e0f-4a53-8a3a-000000000001",
		kind: "task-event",
		eventId: null,
	} as const;
	// Later, outside the request's own async context.
	const socket = host.socketScope();
	await socket.scope(() => dispatchBackgroundJob(job));
	await socket.close();
	await host.requestScope()(() => dispatchBackgroundJob(job));
	expect(seen.contexts).toEqual([ctx, ctx]);
});
