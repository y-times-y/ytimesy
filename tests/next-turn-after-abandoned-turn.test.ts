import { afterEach, expect, it, vi } from "vitest";
import { durableObjectState } from "./support/durable-object-state";

/**
 * A turn whose machine could not start is given up on after a few refusals.
 * The chat's next message is a new turn: it gets its own attempts.
 */

const mocks = vi.hoisted(() => ({ step: vi.fn(), query: vi.fn() }));
vi.mock("cloudflare:workers", () => ({
	env: {},
	WorkflowEntrypoint: class {},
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
vi.mock("../src/server/adapters/crew-facts", () => ({
	readChatCrewScope: async () => null,
}));
vi.mock("../src/server/adapters/database", () => ({
	database: () => ({ query: mocks.query }),
}));
vi.mock("../src/server/jobs/model-workflow-executor", () => ({
	executeModelStep: mocks.step,
	executeWorkflowRequest: vi.fn(),
}));
vi.mock("../src/server/edge/background-jobs", () => ({
	BackgroundJobRunner: class {},
	admitQueuedTurns: vi.fn(),
	runBackgroundJob: vi.fn(),
	startBackgroundJob: vi.fn(),
}));

import {
	CERTAIN_START_ATTEMPTS,
	TRANSIENT_RETRY_WINDOW_MS,
} from "../src/domain/turn-interruption";
import { ModelConversation } from "../src/server/edge/executor";

const scope = {
	userId: "u",
	sessionId: "00000000-0000-4000-8000-000000000003",
};
const first = {
	turnId: "00000000-0000-4000-8000-000000000001",
	leaseId: "00000000-0000-4000-8000-000000000002",
};
const next = {
	turnId: "00000000-0000-4000-8000-000000000004",
	leaseId: "00000000-0000-4000-8000-000000000005",
};

afterEach(() => vi.resetAllMocks());

function conversation() {
	const state = durableObjectState();
	const object = new ModelConversation(
		state.ctx as never,
		{
			HYPERDRIVE: { connectionString: "fixture" },
			DATABASE_URL: "postgres://fixture",
			MODEL_WORKFLOW_SECRET: "s".repeat(32),
			MODEL_EXECUTION_ENABLED: "1",
		} as never,
	);
	const { sql } = state.ctx.storage;
	return {
		object,
		/** The object's next turn alarm, without waiting out its backoff. */
		async alarm() {
			sql.exec("update conversation_wake set at=0 where purpose='turn'");
			await object.alarm();
		},
		activeTurn: () => sql.exec("select turn_id as id from turn_loop").toArray(),
	};
}

it("a message sent after a turn was given up on is tried itself, not failed for the old turn's refusals", async () => {
	mocks.query.mockResolvedValue({ rowCount: 0, rows: [] });
	mocks.step.mockRejectedValue(
		Object.assign(new Error("The snapshot does not exist."), {
			name: "WorkspaceProvisionError",
			_tag: "WorkspaceProvisionError",
		}),
	);
	const chat = conversation();
	await chat.object.startTurn(scope, first);
	for (let attempt = 0; attempt <= CERTAIN_START_ATTEMPTS; attempt++)
		await chat.alarm();
	expect(chat.activeTurn()).toEqual([]);
	const triedForFirst = mocks.step.mock.calls.length;

	mocks.step.mockResolvedValue("completed");
	await chat.object.startTurn(scope, next);
	await chat.alarm();

	expect(mocks.step.mock.calls.slice(triedForFirst).map(([s]) => s)).toEqual([
		{ ...next, index: 1 },
	]);
});

it("a message sent after an outage outlasted a turn gets an outage window of its own", async () => {
	const start = Date.now();
	const clock = vi.spyOn(Date, "now").mockReturnValue(start);
	mocks.query.mockResolvedValue({ rowCount: 0, rows: [] });
	mocks.step.mockRejectedValue(
		Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
	);
	const chat = conversation();
	await chat.object.startTurn(scope, first);
	await chat.alarm();
	clock.mockReturnValue(start + TRANSIENT_RETRY_WINDOW_MS + 1);
	await chat.alarm();
	expect(chat.activeTurn()).toEqual([]);

	mocks.step.mockClear();
	mocks.step.mockResolvedValue("completed");
	await chat.object.startTurn(scope, next);
	await chat.alarm();
	clock.mockRestore();

	expect(mocks.step.mock.calls.map(([step]) => step)).toEqual([
		{ ...next, index: 1 },
	]);
});
