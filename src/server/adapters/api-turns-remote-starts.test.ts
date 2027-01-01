import { beforeEach, expect, it, vi } from "vitest";
import { localRevision } from "#/domain/local-route";
import {
	CHATS_CLOSED_REFUSAL,
	REMOTE_STARTS_REFUSAL,
} from "#/domain/remote-starts";
import {
	withCallerDevice,
	withQueuedDelivery,
	withWebRequestDevice,
} from "./caller-device";

/**
 * "Let my other devices start chats here" at the enqueue gate: a turn queued
 * for a computer's chat from a browser, a phone or another computer is
 * refused while the computer's setting is off, with the chat row locked and
 * before any turn row exists (docs/local-execution.md, "Remote starts").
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
function chatOnComputer(options: {
	remoteStarts: boolean;
	/** "Let my other devices use chats here" (on unless a test turns it off). */
	remoteReads?: boolean;
	/** A Super agent (Y2) or a thread of another chat: never an existing-chat follow-up. */
	chatRole?: string | null;
	parentSessionId?: string | null;
	/** A fork made on the computer: no parent, but a fork-origin marker. */
	forkedHere?: boolean;
}) {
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
						chat_role: options.chatRole ?? null,
						parent_session_id: options.parentSessionId ?? null,
						parent_on_device: false,
						forked_here: options.forkedHere ?? false,
						y_squared: false,
						device_reads: options.remoteReads ?? true,
					},
				],
			};
		if (sql.startsWith("select remote_starts from local_device"))
			return { rows: [{ remote_starts: options.remoteStarts }] };
		return { rows: [] };
	});
}

const inserted = () =>
	mocks.query.mock.calls.some(([sql]) =>
		String(sql).startsWith("with queued as (insert into api_turn"),
	);

beforeEach(() => {
	mocks.query.mockReset();
	mocks.release.mockReset();
});

it("allows a browser's follow-up into a chat already on the computer while remote starts are off", async () => {
	chatOnComputer({ remoteStarts: false });
	await withCallerDevice(null, () => enqueueApiTurn(input));
	expect(inserted()).toBe(true);
	mocks.query.mockReset();
	chatOnComputer({ remoteStarts: false });
	await withCallerDevice("22222222-2222-4222-8222-222222222222", () =>
		enqueueApiTurn(input),
	);
	expect(inserted()).toBe(true);
});

it("refuses a browser's turn into a Super agent (Y2) thread on a computer that does not accept remote starts", async () => {
	chatOnComputer({ remoteStarts: false, chatRole: "y2" });
	await expect(
		withCallerDevice(null, () => enqueueApiTurn(input)),
	).rejects.toThrow(REMOTE_STARTS_REFUSAL);
	expect(inserted()).toBe(false);
	expect(mocks.query).toHaveBeenCalledWith("rollback");
});

it("refuses a browser's turn into a fork or thread (it has a parent) there", async () => {
	chatOnComputer({ remoteStarts: false, parentSessionId: "parent-chat" });
	await expect(
		withCallerDevice(null, () => enqueueApiTurn(input)),
	).rejects.toThrow(REMOTE_STARTS_REFUSAL);
	expect(inserted()).toBe(false);
});

it("refuses a browser's send into a fork made on the computer (no parent row, but a fork) while remote starts are off", async () => {
	chatOnComputer({ remoteStarts: false, forkedHere: true });
	await expect(
		withCallerDevice(null, () => enqueueApiTurn(input)),
	).rejects.toThrow(REMOTE_STARTS_REFUSAL);
	expect(inserted()).toBe(false);
});

it("still queues a send into that fork from the computer itself, or with remote starts on", async () => {
	chatOnComputer({ remoteStarts: false, forkedHere: true });
	await withCallerDevice(DEVICE, () => enqueueApiTurn(input));
	expect(inserted()).toBe(true);
	mocks.query.mockReset();
	chatOnComputer({ remoteStarts: true, forkedHere: true });
	await withCallerDevice(null, () => enqueueApiTurn(input));
	expect(inserted()).toBe(true);
});

it("refuses another computer's app too", async () => {
	chatOnComputer({ remoteStarts: false, chatRole: "y2" });
	await expect(
		withCallerDevice("22222222-2222-4222-8222-222222222222", () =>
			enqueueApiTurn(input),
		),
	).rejects.toThrow(REMOTE_STARTS_REFUSAL);
});

it("queues a turn from the desktop app on that same computer", async () => {
	chatOnComputer({ remoteStarts: false });
	await withCallerDevice(DEVICE, () => enqueueApiTurn(input));
	expect(inserted()).toBe(true);
});

it("queues a browser's turn once the computer accepts remote starts", async () => {
	chatOnComputer({ remoteStarts: true });
	await withCallerDevice(null, () => enqueueApiTurn(input));
	expect(inserted()).toBe(true);
});

it("treats a web request with a device header it cannot verify as a browser", async () => {
	chatOnComputer({ remoteStarts: false, chatRole: "y2" });
	await expect(
		withWebRequestDevice(new Headers({ "x-ytimesy-device": "ytdi1.a.b" }), () =>
			enqueueApiTurn(input),
		),
	).rejects.toThrow(REMOTE_STARTS_REFUSAL);
	await expect(
		withWebRequestDevice(new Headers(), () => enqueueApiTurn(input)),
	).rejects.toThrow(REMOTE_STARTS_REFUSAL);
});

it("lets the cloud's own work through (no request): it only continues a chat already on the computer", async () => {
	chatOnComputer({ remoteStarts: false });
	await withCallerDevice(undefined, () => enqueueApiTurn(input));
	expect(inserted()).toBe(true);
	// Outside any web request at all, the same.
	mocks.query.mockReset();
	chatOnComputer({ remoteStarts: false });
	await enqueueApiTurn(input);
	expect(inserted()).toBe(true);
});

it("a queued message's delivery inside a request is not a new remote start", async () => {
	chatOnComputer({ remoteStarts: false });
	await withCallerDevice(null, () =>
		withQueuedDelivery(() => enqueueApiTurn(input)),
	);
	expect(inserted()).toBe(true);
});

it("reads the setting only when the other facts do not already allow the turn", async () => {
	chatOnComputer({ remoteStarts: false });
	await enqueueApiTurn(input);
	expect(
		mocks.query.mock.calls.some(([sql]) =>
			String(sql).startsWith("select remote_starts"),
		),
	).toBe(false);
});

const OTHER = "22222222-2222-4222-8222-222222222222";

it("refuses a browser's or another computer's message into an existing chat once the computer closed its chats to other devices", async () => {
	for (const caller of [null, OTHER])
		for (const remoteStarts of [false, true]) {
			mocks.query.mockReset();
			chatOnComputer({ remoteStarts, remoteReads: false });
			await expect(
				withCallerDevice(caller, () => enqueueApiTurn(input)),
			).rejects.toThrow(CHATS_CLOSED_REFUSAL);
			expect(inserted()).toBe(false);
			expect(mocks.query).toHaveBeenCalledWith("rollback");
		}
});

it("a computer that closed its chats still takes its own messages, the cloud's own work and a message accepted earlier", async () => {
	const closed = { remoteStarts: false, remoteReads: false };
	chatOnComputer(closed);
	await withCallerDevice(DEVICE, () => enqueueApiTurn(input));
	expect(inserted()).toBe(true);
	mocks.query.mockReset();
	chatOnComputer(closed);
	await withCallerDevice(undefined, () => enqueueApiTurn(input));
	expect(inserted()).toBe(true);
	mocks.query.mockReset();
	chatOnComputer(closed);
	await withCallerDevice(null, () =>
		withQueuedDelivery(() => enqueueApiTurn(input)),
	);
	expect(inserted()).toBe(true);
});
