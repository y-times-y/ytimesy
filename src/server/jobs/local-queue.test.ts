import { describe, expect, it } from "vitest";
import type {
	OutboxEntry,
	OutgoingStore,
	QueuedSend,
} from "../../domain/local-outgoing";
import { createLocalQueue } from "./local-queue";
import type { LocalSendRequest, LocalSendResult } from "./local-send";

const CHAT = "11111111-1111-4111-8111-111111111111";
const ROUTE = "local/anthropic/x";

/** A store that holds the queue in memory (the real one is sealed SQLite). */
function memoryStore(): OutgoingStore & { blobs: Map<string, Uint8Array> } {
	const queue: QueuedSend[] = [];
	const outbox: OutboxEntry[] = [];
	const blobs = new Map<string, Uint8Array>();
	return {
		blobs,
		outboxPut: (entry) => void outbox.push(entry),
		outboxRemove: () => undefined,
		outboxList: () => outbox,
		queuePut(entry) {
			if (!queue.some((held) => held.messageId === entry.messageId))
				queue.push(entry);
		},
		queueList: (chatId) => queue.filter((entry) => entry.chatId === chatId),
		queueChats: () => [...new Set(queue.map((entry) => entry.chatId))],
		queueUpdate(entry) {
			const at = queue.findIndex((held) => held.messageId === entry.messageId);
			if (at >= 0) queue[at] = entry;
		},
		queueRemove(messageId) {
			const at = queue.findIndex((entry) => entry.messageId === messageId);
			if (at >= 0) queue.splice(at, 1);
		},
		putBlob(bytes) {
			const hash = `h${blobs.size}`.padEnd(64, "0");
			blobs.set(hash, bytes);
			return hash;
		},
		blob: (hash) => blobs.get(hash) ?? null,
	};
}

const request = (n: number, extra: Partial<LocalSendRequest> = {}) =>
	({
		chatId: CHAT,
		text: `message ${n}`,
		modelId: ROUTE,
		clientTurnId: `turn-${n}`,
		messageId: `msg-${n}`,
		...extra,
	}) satisfies LocalSendRequest;

/** A chat that runs one turn at a time, like the real one: a start while one runs declines. */
function fixture(
	options: {
		declineWith?: (r: LocalSendRequest) => string | null;
		runsAlone?: (r: LocalSendRequest) => boolean;
		now?: () => number;
	} = {},
) {
	const store = memoryStore();
	const started: LocalSendRequest[] = [];
	const dropped: { entry: QueuedSend; reason: string }[] = [];
	let running = false;
	const queue = createLocalQueue({
		store,
		idle: () => !running,
		start: async (req): Promise<LocalSendResult> => {
			const reason = options.declineWith?.(req) ?? null;
			if (reason) return { started: false, reason: reason as never };
			if (running) return { started: false, reason: "turn-running" };
			running = true;
			started.push(req);
			return {
				started: true,
				turnId: req.clientTurnId,
				messageId: req.messageId ?? "",
			};
		},
		dropped: (entry, reason) => dropped.push({ entry, reason }),
		...(options.runsAlone ? { runsAlone: options.runsAlone } : {}),
		...(options.now ? { now: options.now } : {}),
	});
	const finishTurn = async (ending?: {
		stopped?: boolean;
		stoppedAt?: number | null;
	}) => {
		running = false;
		await queue.turnEnded(CHAT, ending);
	};
	return { store, started, dropped, queue, finishTurn };
}

describe("Send now and Edit on a waiting message", () => {
	it("offers a released message to the running turn, with its rewritten text, until the turn has read it", async () => {
		const f = fixture();
		await f.queue.submit(request(1));
		await f.queue.submit(request(2));
		await f.queue.submit(request(3));
		let told = 0;
		const stop = f.queue.onRelease(CHAT, () => told++);
		expect(f.queue.released(CHAT)).toEqual([]);
		expect(f.queue.release(CHAT, "msg-3", "message 3, shorter")).toBe(true);
		expect(told).toBe(1);
		const [offered, ...others] = f.queue.released(CHAT);
		expect(others).toEqual([]);
		expect(offered).toMatchObject({
			text: "message 3, shorter",
			item: { id: "msg-3", kind: "userMessage" },
		});
		f.queue.taken(CHAT, "msg-3");
		expect(f.queue.waiting(CHAT).map((entry) => entry.messageId)).toEqual([
			"msg-2",
		]);
		stop();
		f.queue.release(CHAT, "msg-2");
		expect(told, "the turn left").toBe(1);
	});

	it("starts a released message no turn read first, once the turn ends", async () => {
		const f = fixture();
		await f.queue.submit(request(1));
		await f.queue.submit(request(2));
		await f.queue.submit(request(3));
		f.queue.release(CHAT, "msg-3");
		await f.finishTurn();
		await f.finishTurn();
		expect(f.started.map((r) => r.messageId)).toEqual([
			"msg-1",
			"msg-3",
			"msg-2",
		]);
	});

	it("rewrites a waiting message in its place, and says when it no longer waits", async () => {
		const f = fixture();
		await f.queue.submit(request(1));
		await f.queue.submit(request(2));
		await f.queue.submit(request(3));
		expect(f.queue.edit(CHAT, "msg-2", "rewritten")).toBe(true);
		expect(f.queue.edit(CHAT, "msg-2", "  ")).toBe(false);
		await f.finishTurn();
		expect(f.started[1]).toMatchObject({
			messageId: "msg-2",
			text: "rewritten",
		});
		expect(f.queue.edit(CHAT, "msg-2", "too late")).toBe(false);
		expect(f.queue.release(CHAT, "msg-2")).toBe(false);
	});
});

describe("the computer's queue", () => {
	// A person's report (desktop beta.6, local-only mode): a message typed while a
	// Claude Code turn ran said "This chat could not be continued on this
	// computer": the queue declined it as Claude Code's (the server's queue), but
	// a chat that runs here alone has no server queue.
	it("queues a Claude Code message behind a running turn of a chat that runs here alone", async () => {
		const claude = "local/claude-code/claude-sonnet-4-5";
		const f = fixture({ runsAlone: () => true });
		await f.queue.submit(request(1, { modelId: claude }));
		const second = await f.queue.submit(request(2, { modelId: claude }));
		expect(second).toMatchObject({ started: false, queued: true });
		await f.finishTurn();
		expect(f.started.map((r) => r.messageId)).toEqual(["msg-1", "msg-2"]);
	});

	it("keeps a chat that started alone alone for what waits behind its turn, even before the store notes it", async () => {
		const claude = "local/claude-code/claude-sonnet-4-5";
		// Alone when its turn started; the store's mark comes with the turn's first receipt.
		let alone = true;
		const f = fixture({ runsAlone: () => alone });
		await f.queue.submit(request(1, { modelId: claude }));
		alone = false;
		expect(await f.queue.submit(request(2, { modelId: claude }))).toMatchObject(
			{
				queued: true,
			},
		);
	});

	it("still hands a Claude Code message of a chat the server holds to the server's queue", async () => {
		const claude = "local/claude-code/claude-sonnet-4-5";
		const f = fixture({ runsAlone: () => false });
		await f.queue.submit(request(1));
		expect(await f.queue.submit(request(2, { modelId: claude }))).toEqual({
			started: false,
			reason: "claude-code",
		});
	});

	it("does not start waiting messages after the person stopped the turn: they are dropped with a reason", async () => {
		const f = fixture();
		await f.queue.submit(request(1));
		await f.queue.submit(request(2));
		await f.queue.submit(request(3));
		await f.finishTurn({ stopped: true });
		expect(f.started.map((r) => r.messageId)).toEqual(["msg-1"]);
		expect(f.store.queueList(CHAT)).toEqual([]);
		expect(f.dropped.map((d) => [d.entry.messageId, d.reason])).toEqual([
			["msg-2", "stopped"],
			["msg-3", "stopped"],
		]);
		// A send after the stop starts as a new one.
		expect(await f.queue.submit(request(4))).toMatchObject({ started: true });
	});

	// Release smoke (2026-12-21): Stop on a Claude Code chat whose turn left a
	// background task, then a message at once: the old turn was still ending, so
	// the message waited, and the old turn's end dropped it as "stopped" (the
	// person saw nothing). Only messages queued before the Stop are the stop's.
	it("does not drop a message sent after the Stop while the stopped turn was still ending: it starts next", async () => {
		let clock = 1000;
		const f = fixture({ now: () => clock });
		await f.queue.submit(request(1));
		clock = 2000;
		await f.queue.submit(request(2)); // waits behind the turn, before the Stop
		clock = 3000; // the Stop
		clock = 3500;
		await f.queue.submit(request(3)); // sent after the Stop, the old turn still ending
		await f.finishTurn({ stopped: true, stoppedAt: 3000 });
		expect(f.dropped.map((d) => [d.entry.messageId, d.reason])).toEqual([
			["msg-2", "stopped"],
		]);
		expect(f.started.map((r) => r.messageId)).toEqual(["msg-1", "msg-3"]);
	});

	it("starts a send at once when the chat is idle", async () => {
		const f = fixture();
		expect(await f.queue.submit(request(1))).toMatchObject({ started: true });
		expect(f.started.map((r) => r.messageId)).toEqual(["msg-1"]);
		expect(f.store.queueList(CHAT)).toEqual([]);
	});

	it("queues sends behind a running turn and starts them one at a time, in order", async () => {
		const f = fixture();
		await f.queue.submit(request(1));
		expect(await f.queue.submit(request(2))).toEqual({
			started: false,
			queued: true,
			position: 1,
		});
		expect(await f.queue.submit(request(3))).toMatchObject({
			queued: true,
			position: 2,
		});
		expect(f.store.queueList(CHAT).map((e) => e.messageId)).toEqual([
			"msg-2",
			"msg-3",
		]);
		// Nothing starts while the first turn runs.
		await f.queue.pump();
		expect(f.started.map((r) => r.messageId)).toEqual(["msg-1"]);
		await f.finishTurn();
		expect(f.started.map((r) => r.messageId)).toEqual(["msg-1", "msg-2"]);
		expect(f.store.queueList(CHAT).map((e) => e.messageId)).toEqual(["msg-3"]);
		await f.finishTurn();
		expect(f.started.map((r) => r.messageId)).toEqual([
			"msg-1",
			"msg-2",
			"msg-3",
		]);
		expect(f.store.queueList(CHAT)).toEqual([]);
	});

	it("keeps order when a send arrives while the next queued message is being started", async () => {
		const f = fixture();
		await f.queue.submit(request(1));
		await f.queue.submit(request(2));
		// The turn ends: message 2 is next. A new send must not jump ahead of it.
		const ending = f.finishTurn();
		expect(await f.queue.submit(request(3))).toMatchObject({ queued: true });
		await ending;
		expect(f.started.map((r) => r.messageId)).toEqual(["msg-1", "msg-2"]);
		await f.finishTurn();
		expect(f.started.map((r) => r.messageId)).toEqual([
			"msg-1",
			"msg-2",
			"msg-3",
		]);
	});

	it("never queues the same message twice", async () => {
		const f = fixture();
		await f.queue.submit(request(1));
		await f.queue.submit(request(2));
		await f.queue.submit(request(2));
		expect(f.store.queueList(CHAT)).toHaveLength(1);
	});

	it("queues a message with a key in it like any other: the owner decided a person may put a key in their own prompt", async () => {
		const f = fixture();
		await f.queue.submit(request(1));
		expect(
			await f.queue.submit(
				request(2, {
					text: "key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789",
				}),
			),
		).toMatchObject({ queued: true });
		expect(f.store.queueList(CHAT)).toHaveLength(1);
	});

	it("keeps attachment bytes in the store and gives them back when the message starts", async () => {
		const f = fixture();
		await f.queue.submit(request(1));
		const base64 = Buffer.from("FILE-BYTES").toString("base64");
		await f.queue.submit(
			request(2, {
				attachments: [{ name: "a.txt", mediaType: "text/plain", base64 }],
			}),
		);
		const [held] = f.store.queueList(CHAT);
		expect(held?.attachments).toHaveLength(1);
		expect(JSON.stringify(held)).not.toContain(base64);
		await f.finishTurn();
		expect(f.started[1]?.attachments).toEqual([
			{ name: "a.txt", mediaType: "text/plain", base64 },
		]);
	});

	it("drops a message that can no longer start, says why, and goes on to the next", async () => {
		let decline = false;
		const f = fixture({
			declineWith: (r) =>
				decline && r.messageId === "msg-2" ? "route-changed" : null,
		});
		await f.queue.submit(request(1));
		await f.queue.submit(request(2));
		await f.queue.submit(request(3));
		decline = true;
		await f.finishTurn();
		expect(f.dropped).toEqual([
			expect.objectContaining({
				reason: "route-changed",
				entry: expect.objectContaining({ messageId: "msg-2" }),
			}),
		]);
		expect(f.started.map((r) => r.messageId)).toEqual(["msg-1", "msg-3"]);
		expect(f.store.queueList(CHAT)).toEqual([]);
	});

	it("resumes what a restart left in the store", async () => {
		const f = fixture();
		f.store.queuePut({
			chatId: CHAT,
			messageId: "msg-9",
			clientTurnId: "turn-9",
			text: "left over",
			modelId: ROUTE,
			queuedAt: 1,
		});
		await f.queue.pump();
		expect(f.started.map((r) => r.messageId)).toEqual(["msg-9"]);
		expect(f.store.queueList(CHAT)).toEqual([]);
	});
});
