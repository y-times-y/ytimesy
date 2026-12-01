import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
	ConversationDelta,
	ConversationSnapshot,
} from "#/domain/conversation-delivery";
import { LIVE_SOCKET_CLOSE } from "#/domain/live-progress-socket";

vi.mock("../auth/auth", () => ({ requireUser: vi.fn() }));
vi.mock("../services/session-progress", () => ({
	watchableChatSnapshot: vi.fn(),
}));
vi.mock("../adapters/conversation-delivery", () => ({}));

import type { ClientSocket, SocketClose } from "./client-socket";
import {
	handleLiveProgressSocket,
	type LiveSocketDeps,
} from "./live-progress-socket";
import {
	LIVE_AUTHORIZATION_MS,
	LIVE_POLL_IDLE_MS,
	LIVE_POLL_RUNNING_MS,
	MAX_LIVE_VIEWERS,
} from "./live-progress-viewer";

const SESSION = "11111111-1111-4111-8111-111111111111";
const PROJECT = "22222222-2222-4222-8222-222222222222";
const URL_OK = `https://app.test/api/agent/live?projectId=${PROJECT}&sessionId=${SESSION}`;

/** A fake database: the chat's row, and what each read returned. */
function fakeChat(turnStatus: "idle" | "running" = "running") {
	const chat = {
		revision: 10,
		itemsRev: 5,
		turnStatus,
		gone: false,
		reads: { state: 0, snapshot: 0, updateSince: [] as string[] },
		/** What updateSince answers; null: the natural delta for the chat's state. */
		forceUpdate: null as ConversationDelta | ConversationSnapshot | null,
	};
	const snapshot = (): ConversationSnapshot => ({
		userId: "u1",
		sessionId: SESSION,
		revision: String(chat.revision),
		progress: {
			sessionId: SESSION,
			items: [],
			turnStatus: chat.turnStatus,
		},
		window: { itemsRev: String(chat.itemsRev), first: 0, end: 0, hidden: [] },
	});
	const delta = (base: string): ConversationDelta => ({
		kind: "delta",
		userId: "u1",
		sessionId: SESSION,
		revision: String(chat.revision),
		baseItemsRev: base,
		window: { itemsRev: String(chat.itemsRev), first: 0, end: 1 },
		rows: [{ position: 0, item: { id: "a" } }],
		queued: [],
		hasOlderItems: false,
		turnStatus: chat.turnStatus,
	});
	const reads = {
		state: async () => {
			chat.reads.state++;
			return chat.gone
				? null
				: { revision: String(chat.revision), turnStatus: chat.turnStatus };
		},
		snapshot: async () => {
			chat.reads.snapshot++;
			return snapshot();
		},
		updateSince: async (since: string) => {
			chat.reads.updateSince.push(since);
			return chat.forceUpdate ?? delta(since);
		},
	};
	return { chat, snapshot, reads };
}

function fakeSocket() {
	const sent: string[] = [];
	let closeListener: (close?: SocketClose) => void = () => {};
	let messageListener: (data: string | Uint8Array, binary: boolean) => void =
		() => {};
	const socket = {
		open: true,
		sent,
		closed: null as null | { code?: number; reason?: string },
		send: (data: string | Uint8Array) => {
			sent.push(String(data));
		},
		close(code?: number, reason?: string) {
			socket.open = false;
			socket.closed = { code, reason };
		},
		onMessage: (listener: typeof messageListener) => {
			messageListener = listener;
		},
		onClose: (listener: typeof closeListener) => {
			closeListener = listener;
		},
		receive: (text: string) => messageListener(text, false),
		browserCloses: () => closeListener({ code: 1000 }),
	};
	return socket;
}

const openSockets: ReturnType<typeof fakeSocket>[] = [];
function setup(fake = fakeChat()) {
	const { chat } = fake;
	const held: Promise<unknown>[] = [];
	const sockets: ReturnType<typeof fakeSocket>[] = [];
	const deps: LiveSocketDeps = {
		trustedOrigins: () => ["https://app.test"],
		requireUser: vi.fn(async () => ({ id: "u1" })),
		watchableSnapshot: vi.fn(async () => fake.snapshot()),
		readsFor: () => fake.reads,
		accept: () => {
			const server = fakeSocket();
			sockets.push(server);
			openSockets.push(server);
			return { client: server, server: server as unknown as ClientSocket };
		},
		upgrade: () => ({ status: 101 }) as unknown as Response,
		hold: (work) => {
			held.push(work);
		},
	};
	const connect = (
		headers: Record<string, string> = {
			upgrade: "websocket",
			origin: "https://app.test",
		},
		url = URL_OK,
	) => handleLiveProgressSocket(new Request(url, { headers }), deps);
	return { chat, fake, deps, held, sockets, connect };
}

const messages = (socket: { sent: string[] }) =>
	socket.sent.map((text) => JSON.parse(text));

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(async () => {
	for (const socket of openSockets.splice(0)) socket.browserCloses();
	await vi.advanceTimersByTimeAsync(0);
	vi.useRealTimers();
});

it("refuses a foreign origin, a missing upgrade and a user who may not watch", async () => {
	const { connect, deps, sockets } = setup();
	expect(
		(await connect({ upgrade: "websocket", origin: "https://evil.test" }))
			?.status,
	).toBe(403);
	expect((await connect({ origin: "https://app.test" }))?.status).toBe(426);
	vi.mocked(deps.watchableSnapshot).mockResolvedValueOnce(null);
	expect((await connect())?.status).toBe(404);
	vi.mocked(deps.requireUser).mockRejectedValueOnce(
		new Response(null, { status: 401 }),
	);
	expect((await connect())?.status).toBe(401);
	expect(sockets).toHaveLength(0);
});

it("ignores other paths", async () => {
	const { deps } = setup();
	expect(
		await handleLiveProgressSocket(new Request("https://app.test/x"), deps),
	).toBeNull();
});

it("sends the full snapshot at connect", async () => {
	const { connect, sockets } = setup();
	expect((await connect())?.status).toBe(101);
	const [first] = messages(sockets[0]);
	expect(first.revision).toBe("10");
	expect(first.progress.sessionId).toBe(SESSION);
	expect(first.progress.window.itemsRev).toBe("5");
});

it("sends a delta when the revision moves, nothing when it does not", async () => {
	const { connect, sockets, chat } = setup();
	await connect();
	await vi.advanceTimersByTimeAsync(LIVE_POLL_RUNNING_MS);
	expect(sockets[0].sent).toHaveLength(1);
	expect(chat.reads.updateSince).toEqual([]);
	chat.revision = 11;
	chat.itemsRev = 6;
	await vi.advanceTimersByTimeAsync(LIVE_POLL_RUNNING_MS);
	expect(chat.reads.updateSince).toEqual(["5"]);
	const last = messages(sockets[0]).at(-1);
	expect(last.revision).toBe("11");
	expect(last.delta.baseItemsRev).toBe("5");
	expect(last.progress).toBeUndefined();
	// The next change is a delta against the one just sent.
	chat.revision = 12;
	chat.itemsRev = 7;
	await vi.advanceTimersByTimeAsync(LIVE_POLL_RUNNING_MS);
	expect(chat.reads.updateSince).toEqual(["5", "6"]);
});

it("sends a full snapshot when the delta's base is not the viewer's copy", async () => {
	const { connect, sockets, chat } = setup();
	await connect();
	chat.revision = 11;
	chat.itemsRev = 6;
	chat.forceUpdate = {
		kind: "delta",
		userId: "u1",
		sessionId: SESSION,
		revision: "11",
		baseItemsRev: "4",
		window: { itemsRev: "6", first: 0, end: 1 },
		rows: [],
		queued: [],
		hasOlderItems: false,
		turnStatus: "running",
	};
	await vi.advanceTimersByTimeAsync(LIVE_POLL_RUNNING_MS);
	const last = messages(sockets[0]).at(-1);
	expect(last.progress.window.itemsRev).toBe("6");
	expect(last.delta).toBeUndefined();
	expect(chat.reads.snapshot).toBe(1);
});

it("passes on a full snapshot the database chose over a delta", async () => {
	const { connect, sockets, chat } = setup();
	await connect();
	chat.revision = 11;
	chat.forceUpdate = fakeChatSnapshot(chat, 11);
	await vi.advanceTimersByTimeAsync(LIVE_POLL_RUNNING_MS);
	expect(messages(sockets[0]).at(-1).progress).toBeDefined();
});

function fakeChatSnapshot(
	chat: ReturnType<typeof fakeChat>["chat"],
	revision: number,
): ConversationSnapshot {
	return {
		userId: "u1",
		sessionId: SESSION,
		revision: String(revision),
		progress: { sessionId: SESSION, items: [], turnStatus: chat.turnStatus },
		window: { itemsRev: "9", first: 0, end: 0, hidden: [] },
	};
}

it("closes with the re-authorization code once the window ends", async () => {
	const { connect, sockets } = setup();
	await connect();
	await vi.advanceTimersByTimeAsync(LIVE_AUTHORIZATION_MS + 2_000);
	expect(sockets[0].closed?.code).toBe(LIVE_SOCKET_CLOSE.reauthorize);
});

it("closes with the gone code when the chat is deleted", async () => {
	const { connect, sockets, chat } = setup();
	await connect();
	chat.gone = true;
	await vi.advanceTimersByTimeAsync(LIVE_POLL_RUNNING_MS);
	expect(sockets[0].closed?.code).toBe(LIVE_SOCKET_CLOSE.gone);
});

it("closes so the browser reconnects when a read fails", async () => {
	const { connect, sockets, fake } = setup();
	await connect();
	const failing = vi
		.spyOn(fake.reads, "state")
		.mockRejectedValue(new Error("x"));
	await vi.advanceTimersByTimeAsync(LIVE_POLL_RUNNING_MS);
	expect(failing).toHaveBeenCalled();
	expect(sockets[0].closed?.code).toBe(1011);
});

it("answers a ping with a pong", async () => {
	const { connect, sockets } = setup();
	await connect();
	sockets[0].receive("ping");
	expect(sockets[0].sent.at(-1)).toBe("pong");
});

it("refuses the viewer past the cap and frees a slot when one closes", async () => {
	const { connect, sockets, held } = setup(fakeChat("idle"));
	for (let n = 0; n < MAX_LIVE_VIEWERS; n++)
		expect((await connect())?.status).toBe(101);
	expect((await connect())?.status).toBe(429);
	sockets[0].browserCloses();
	await held[0];
	expect((await connect())?.status).toBe(101);
	for (const socket of sockets) socket.browserCloses();
	await Promise.all(held);
});

it("polls slowly while idle and fast again once a turn runs", async () => {
	const { connect, chat, sockets } = setup(fakeChat("idle"));
	await connect();
	await vi.advanceTimersByTimeAsync(LIVE_POLL_RUNNING_MS * 3);
	expect(chat.reads.state).toBe(0);
	await vi.advanceTimersByTimeAsync(LIVE_POLL_IDLE_MS);
	expect(chat.reads.state).toBe(1);
	chat.turnStatus = "running";
	chat.revision = 11;
	chat.itemsRev = 6;
	// The next slow tick notices; the ones after it are fast.
	await vi.advanceTimersByTimeAsync(LIVE_POLL_IDLE_MS);
	expect(chat.reads.state).toBeGreaterThan(2);
	const before = chat.reads.state;
	await vi.advanceTimersByTimeAsync(LIVE_POLL_RUNNING_MS * 4);
	expect(chat.reads.state - before).toBe(4);
	sockets[0].browserCloses();
});

it("stops polling and settles once the browser closes", async () => {
	const { connect, chat, sockets, held } = setup();
	await connect();
	sockets[0].browserCloses();
	await held[0];
	const before = chat.reads.state;
	await vi.advanceTimersByTimeAsync(LIVE_POLL_IDLE_MS * 3);
	expect(chat.reads.state).toBe(before);
	expect(vi.getTimerCount()).toBe(0);
});
