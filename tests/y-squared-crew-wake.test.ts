import { afterEach, expect, it, vi } from "vitest";

// A wake the due crew sends into Y²'s chat queues a turn; that turn must
// be admitted at once, not left for the minute's admission sweep (156 wakes
// in a week waited for it: "Cloudflare turn wake is unavailable").
const seen = vi.hoisted(() => ({
	admitted: 0,
	jobs: [] as unknown[],
}));
vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("../src/server/adapters/database-scope", () => ({
	withDatabaseScope: async (_url: string, run: () => Promise<unknown>) => run(),
}));
vi.mock("../src/server/edge/y-squared-crew-pg", () => ({
	crewRead: vi.fn(),
	crewTransaction: vi.fn(),
}));
vi.mock("../src/server/adapters/local-devices", () => ({
	chatPlacement: async () => null,
}));
vi.mock("../src/server/adapters/agent-sessions", () => ({
	agentSessionMetadataForOwner: async () => ({
		id: "00000000-0000-4000-8000-000000000002",
		projectId: "00000000-0000-4000-8000-000000000003",
	}),
}));
vi.mock("../src/server/edge/crew-alarm", () => ({
	runCrewAlarm: async (input: {
		enqueue: (
			target: { userId: string; sessionId: string },
			at: number,
			body: string,
		) => Promise<unknown>;
	}) =>
		input.enqueue(
			{ userId: "u", sessionId: "00000000-0000-4000-8000-000000000002" },
			1,
			"wake",
		),
}));
// The send queues the turn and asks for its wake, as sendComposerMessage does.
vi.mock("../src/server/services/y-wake-delivery", async () => {
	const { dispatchBackgroundJob } = await import(
		"../src/server/adapters/background-job-dispatch"
	);
	return {
		deliverY2Wake: async () =>
			dispatchBackgroundJob({
				id: "00000000-0000-4000-8000-000000000004",
				kind: "model-admission",
			}),
	};
});
vi.mock("../src/server/edge/background-jobs", () => ({
	admitQueuedTurns: async () => {
		seen.admitted++;
	},
	startBackgroundJob: async (_env: unknown, job: unknown) => {
		seen.jobs.push(job);
		return "queued";
	},
}));

import { runCrewDue } from "../src/server/edge/y-squared-crew-service";

afterEach(() => {
	seen.admitted = 0;
	seen.jobs = [];
	vi.unstubAllEnvs();
});

it("admits the turn a crew wake queues in the same run", async () => {
	await runCrewDue(
		{ HYPERDRIVE: { connectionString: "fixture" } } as never,
		"00000000-0000-4000-8000-000000000003",
		0,
	);
	expect(seen.admitted).toBe(1);
	// Admitted in place: no job runner object and alarm in between.
	expect(seen.jobs).toEqual([]);
});
