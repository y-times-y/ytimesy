import { afterEach, expect, it, vi } from "vitest";

const handlers = vi.hoisted(() => ({ deliver: vi.fn(), claim: vi.fn() }));
vi.mock("cloudflare:workers", () => ({
	DurableObject: class {
		constructor(
			public ctx: unknown,
			public env: unknown,
		) {}
	},
}));
vi.mock("../src/server/adapters/database-scope", () => ({
	withDatabaseScope: async (_url: string, run: () => Promise<unknown>) => run(),
}));
vi.mock("../src/server/adapters/api-turns", () => ({
	claimApiTurn: handlers.claim,
}));
vi.mock("../src/server/services/background-job-delivery", () => ({
	deliverBackgroundJob: handlers.deliver,
}));

import {
	admitQueuedTurns,
	runBackgroundJob,
} from "../src/server/edge/background-jobs";

const id = "00000000-0000-4000-8000-000000000001";
function environment() {
	const createBatch = vi.fn(async (_batch: unknown[]) => []);
	return {
		createBatch,
		env: {
			HYPERDRIVE: { connectionString: "fixture" },
			MODEL_CONVERSATIONS: {
				getByName: (name: string) => ({
					startTurn: async (scope: unknown, turn: unknown) => {
						await createBatch([{ name, scope, turn }]);
						return true;
					},
				}),
			},
			PROJECT_ENVIRONMENTS: {
				getByName: (name: string) => ({
					start: async (request: unknown) => {
						await createBatch([{ name, request }]);
					},
				}),
			},
			ENVIRONMENT_EXECUTION_ENABLED: "1",
		} as never,
	};
}
afterEach(() => {
	vi.unstubAllEnvs();
	vi.resetAllMocks();
});

it("preserves the refresh recipe and job identity when admitting environment work", async () => {
	const { env, createBatch } = environment();
	await runBackgroundJob(env, {
		id,
		kind: "prepare",
		workspaceId: "w",
		force: false,
		repairModel: null,
	});
	expect(createBatch).toHaveBeenCalledWith([
		{
			name: "w",
			request: {
				requestId: id,
				workspaceId: "w",
				force: false,
				repairModel: null,
			},
		},
	]);
});

it("claims only Cloudflare turns and dispatches their persisted lease identities", async () => {
	vi.stubEnv("MODEL_EXECUTION_ENABLED", "1");
	handlers.claim
		.mockResolvedValueOnce({
			id,
			lease_id: "00000000-0000-4000-8000-000000000002",
			user_id: "u",
			session_id: "s",
		})
		.mockResolvedValueOnce(null);
	const { env, createBatch } = environment();
	await runBackgroundJob(env, { id, kind: "model-admission" });
	expect(handlers.claim.mock.calls[0][2]).toBe("durable-object");
	expect(createBatch).toHaveBeenCalledWith([
		expect.objectContaining({
			scope: { userId: "u", sessionId: "s" },
			turn: { turnId: id, leaseId: "00000000-0000-4000-8000-000000000002" },
		}),
	]);
});

it("admits a sent message's turn directly, and a repeated admission finds nothing to start", async () => {
	vi.stubEnv("MODEL_EXECUTION_ENABLED", "1");
	handlers.claim
		.mockResolvedValueOnce({
			id,
			lease_id: "00000000-0000-4000-8000-000000000002",
			user_id: "u",
			session_id: "s",
		})
		.mockResolvedValue(null);
	const { env, createBatch } = environment();
	await admitQueuedTurns(env);
	await admitQueuedTurns(env);
	expect(createBatch).toHaveBeenCalledTimes(1);
	expect(createBatch).toHaveBeenCalledWith([
		expect.objectContaining({
			turn: { turnId: id, leaseId: "00000000-0000-4000-8000-000000000002" },
		}),
	]);
});

it("refuses to admit turns while model execution is disabled", async () => {
	vi.stubEnv("MODEL_EXECUTION_ENABLED", "0");
	await expect(admitQueuedTurns(environment().env)).rejects.toThrow(
		"Model execution is disabled.",
	);
	expect(handlers.claim).not.toHaveBeenCalled();
});
