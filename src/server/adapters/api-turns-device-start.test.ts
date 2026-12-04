import { beforeEach, expect, it, vi } from "vitest";
import { localRevision } from "#/domain/local-route";
import { withCallerDevice } from "./caller-device";
import { withDeviceStart } from "./device-start-scope";

/**
 * A computer's own send (local-first phase 2): inside `withDeviceStart` the
 * turn is created with the computer's id, already running under its lease,
 * and the message keeps the computer's start time. Outside it nothing changes
 * (the queued insert with a new id).
 */
const mocks = vi.hoisted(() => ({
	query: vi.fn(),
	release: vi.fn(),
}));
vi.mock("./turn-start", () => ({
	startQueuedTurnsDirectly: vi.fn(async () => false),
}));
vi.mock("../jobs/conversation-delivery", () => ({
	relayConversationDeliveriesOnce: vi.fn(async () => undefined),
}));
vi.mock("./background-job-dispatch", () => ({
	dispatchBackgroundJob: vi.fn(async () => true),
}));
vi.mock("./analytics", () => ({ captureServerAnalytics: vi.fn() }));
vi.mock("./turn-history-mirror", () => ({ mirrorTurnHistory: vi.fn() }));
vi.mock("./conversation-progress-wake", () => ({
	wakeConversationProgress: vi.fn(async () => undefined),
}));
vi.mock("./database", () => ({
	database: () => ({ connect: async () => mocks, query: mocks.query }),
}));

const { enqueueApiTurn } = await import("./api-turns");

const DEVICE = "11111111-1111-4111-8111-111111111111";
const input = {
	userId: "owner",
	sessionId: "chat",
	connectionId: null,
	revision: localRevision("openai"),
	modelId: "gpt-6",
	routeId: "local/openai/gpt-6",
	messages: [],
	items: [],
};

/** The chat is on a computer; `remoteStarts` is that computer's setting. */
function chatOnComputer(options: { remoteStarts: boolean }) {
	mocks.query.mockImplementation(async (sql: string) => {
		if (sql.startsWith("with connection as"))
			return {
				rows: [
					{
						connected: true,
						found: true,
						turn_status: "idle",
						existing: false,
						execution_place: "device",
						device_id: DEVICE,
						parent_on_device: false,
						y_squared: false,
					},
				],
			};
		if (sql.startsWith("select remote_starts from local_device"))
			return { rows: [{ remote_starts: options.remoteStarts }] };
		return { rows: [] };
	});
}

beforeEach(() => {
	mocks.query.mockReset();
	mocks.release.mockReset();
});

const TURN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LEASE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MESSAGE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const user = (startedAt: number) => ({
	kind: "userMessage" as const,
	id: MESSAGE,
	text: "hi",
	timing: { startedAt },
});
const insertCall = () =>
	mocks.query.mock.calls.find(([sql]) =>
		String(sql).startsWith("with queued as (insert into api_turn"),
	) as [string, unknown[]] | undefined;

it("creates the computer's turn with its id and lease, running, and keeps its start time", async () => {
	chatOnComputer({ remoteStarts: false });
	await withCallerDevice(DEVICE, () =>
		withDeviceStart({ turnId: TURN, leaseId: LEASE, startedAt: 1234 }, () =>
			enqueueApiTurn({
				...input,
				idempotencyKey: MESSAGE,
				appendItems: [user(99) as never],
				messages: [{ role: "user", content: "hi" }],
			}),
		),
	);
	const [sql, params] = insertCall() as [string, unknown[]];
	expect(params[0]).toBe(TURN);
	// The lease is the 20th parameter; with it the row is running, never queued.
	expect(params[19]).toBe(LEASE);
	expect(sql).toContain(
		"case when $20::uuid is null then 'queued' else 'running' end",
	);
	const written = JSON.parse(String(params[7])) as {
		id: string;
		timing: { startedAt: number };
	}[];
	expect(written.find((item) => item.id === MESSAGE)?.timing.startedAt).toBe(
		1234,
	);
});

it("without the scope the turn is queued under a new id and no lease", async () => {
	chatOnComputer({ remoteStarts: false });
	await withCallerDevice(DEVICE, () => enqueueApiTurn(input));
	const [, params] = insertCall() as [string, unknown[]];
	expect(params[0]).not.toBe(TURN);
	expect(params[19]).toBeNull();
});

it("refuses a computer's named turn for anything but its own chat's device turn", async () => {
	mocks.query.mockImplementation(async (sql: string) => {
		if (sql.startsWith("with connection as"))
			return {
				rows: [
					{
						connected: true,
						found: true,
						turn_status: "idle",
						existing: false,
						execution_place: "cloud",
						device_id: null,
						parent_on_device: false,
						y_squared: false,
					},
				],
			};
		return { rows: [] };
	});
	await expect(
		withDeviceStart({ turnId: TURN, leaseId: LEASE }, () =>
			enqueueApiTurn({ ...input, revision: "rev", connectionId: "c" }),
		),
	).rejects.toThrow();
	expect(insertCall()).toBeUndefined();
});

it("refuses a send that would store a message of a chat whose content stays on its computer, before any write (local-first phase 3)", async () => {
	mocks.query.mockImplementation(async (sql: string) => {
		if (sql.startsWith("with connection as"))
			return {
				rows: [
					{
						connected: true,
						found: true,
						turn_status: "idle",
						existing: false,
						execution_place: "device",
						device_id: DEVICE,
						content_home: "device",
						parent_on_device: false,
						y_squared: false,
					},
				],
			};
		return { rows: [] };
	});
	await expect(
		withCallerDevice(DEVICE, () =>
			enqueueApiTurn({ ...input, idempotencyKey: MESSAGE }),
		),
	).rejects.toThrow("This chat's messages stay on its computer.");
	expect(insertCall()).toBeUndefined();
	expect(
		mocks.query.mock.calls.some(([sql]) =>
			String(sql).includes("agent_session_append_rows"),
		),
	).toBe(false);
});
