import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LIVE_SOCKET_CLOSE } from "#/domain/live-progress-socket";
import { hereFrame, parsePhones } from "#/domain/person-presence";
import { parseHubStateMessage } from "#/domain/user-hub";
import type { HubRead } from "../adapters/user-hub-store";
import type { ClientSocket } from "./client-socket";
import {
	runHubViewer,
	USER_HUB_IDLE_POLL_MS,
	USER_HUB_POLL_MS,
} from "./user-hub-viewer";

// A tab's hub socket: the whole map at once, then a poll of the user's
// version that sends only what changed; no Durable Object holds it.

function fakeSocket() {
	const sent: string[] = [];
	let closeListener: (() => void) | undefined;
	let messageListener: ((data: string) => void) | undefined;
	const socket = {
		open: true,
		sent,
		closed: undefined as { code?: number; reason?: string } | undefined,
		send: (data: string) => sent.push(data),
		close(code?: number, reason?: string) {
			socket.open = false;
			socket.closed = { code, reason };
			closeListener?.();
		},
		onMessage: (listener: (data: string) => void) => {
			messageListener = listener;
		},
		onClose: (listener: () => void) => {
			closeListener = listener;
		},
		receive: (data: string) => messageListener?.(data),
		drop: () => {
			socket.open = false;
			closeListener?.();
		},
	};
	return socket;
}

function hub() {
	const state = {
		seq: 3,
		chats: { a: { turnStatus: "running" } } as HubRead["chats"],
		signals: { projects: 100 } as HubRead["signals"],
	};
	const reads = {
		seq: vi.fn(async () => state.seq),
		read: vi.fn(async (after?: number): Promise<HubRead> => {
			return after === undefined
				? { ...state }
				: { seq: state.seq, chats: state.changed ?? {}, signals: {} };
		}),
	};
	return Object.assign(state, {
		reads,
		changed: undefined as HubRead["chats"] | undefined,
	});
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("sends the whole map with the build, then only a change, and nothing while idle", async () => {
	const socket = fakeSocket();
	const source = hub();
	const done = runHubViewer(
		socket as unknown as ClientSocket,
		source.reads,
		"build-1",
	);
	await vi.advanceTimersByTimeAsync(0);
	const whole = parseHubStateMessage(socket.sent[0]);
	expect(whole).toMatchObject({
		full: true,
		build: "build-1",
		seq: 3,
		chats: { a: { turnStatus: "running" } },
		signals: { projects: 100 },
	});
	// Nothing changed: polls send nothing.
	await vi.advanceTimersByTimeAsync(USER_HUB_POLL_MS * 2);
	expect(socket.sent).toHaveLength(1);
	// A chat settles in Postgres: the next poll sends only that entry (no seq: a poll loses nothing).
	source.seq = 4;
	source.changed = { a: { turnStatus: "completed" } };
	await vi.advanceTimersByTimeAsync(USER_HUB_POLL_MS);
	expect(socket.sent).toHaveLength(2);
	const change = parseHubStateMessage(socket.sent[1]);
	expect(change).toMatchObject({ chats: { a: { turnStatus: "completed" } } });
	expect(change?.full).toBeUndefined();
	expect(change?.seq).toBeUndefined();
	// It is read from the version it last sent, not the connect's.
	expect(source.reads.read).toHaveBeenLastCalledWith(3);
	socket.drop();
	await done;
});

it("answers a ping and closes for sign-in again when its window ends", async () => {
	const socket = fakeSocket();
	const source = hub();
	const done = runHubViewer(
		socket as unknown as ClientSocket,
		source.reads,
		"b",
		USER_HUB_POLL_MS * 2,
	);
	await vi.advanceTimersByTimeAsync(0);
	socket.receive("ping");
	expect(socket.sent.at(-1)).toBe("pong");
	await vi.advanceTimersByTimeAsync(USER_HUB_POLL_MS * 3);
	await done;
	expect(socket.closed?.code).toBe(LIVE_SOCKET_CLOSE.reauthorize);
});

it("closes with 1011 when a read fails, so the tab reconnects and reads the whole map", async () => {
	const socket = fakeSocket();
	const source = hub();
	source.reads.read.mockRejectedValueOnce(new Error("db down"));
	const done = runHubViewer(
		socket as unknown as ClientSocket,
		source.reads,
		"b",
	);
	await done;
	expect(socket.closed?.code).toBe(1011);
});

it("polls slowly while no chat runs, and fast again once one starts", async () => {
	const socket = fakeSocket();
	const source = hub();
	source.chats = { a: { turnStatus: "completed" } };
	const done = runHubViewer(
		socket as unknown as ClientSocket,
		source.reads,
		"b",
	);
	await vi.advanceTimersByTimeAsync(0);
	source.reads.seq.mockClear();
	await vi.advanceTimersByTimeAsync(USER_HUB_POLL_MS * 4);
	expect(source.reads.seq).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(USER_HUB_IDLE_POLL_MS);
	expect(source.reads.seq).toHaveBeenCalledTimes(1);
	source.seq = 4;
	source.changed = { a: { turnStatus: "running" } };
	await vi.advanceTimersByTimeAsync(USER_HUB_IDLE_POLL_MS);
	source.reads.seq.mockClear();
	await vi.advanceTimersByTimeAsync(USER_HUB_POLL_MS * 2);
	expect(source.reads.seq).toHaveBeenCalledTimes(2);
	socket.drop();
	await done;
});

it("closes with 1011 and resolves when the first send throws, instead of hanging unhandled", async () => {
	const socket = fakeSocket();
	socket.send = () => {
		throw new TypeError("send() after close");
	};
	const done = runHubViewer(
		socket as unknown as ClientSocket,
		hub().reads,
		"b",
	);
	await vi.advanceTimersByTimeAsync(0);
	await done;
	expect(socket.closed?.code).toBe(1011);
});

it("spreads sign-in windows so tabs opened together do not all close in one instant", async () => {
	const closedAt: number[] = [];
	const runs = [0, 0.99].map(async (random) => {
		const socket = fakeSocket();
		const start = Date.now();
		await runHubViewer(
			socket as unknown as ClientSocket,
			hub().reads,
			"b",
			60_000,
			() => random,
		);
		closedAt.push(Date.now() - start);
	});
	await vi.advanceTimersByTimeAsync(120_000);
	await Promise.all(runs);
	expect(Math.abs(closedAt[0] - closedAt[1])).toBeGreaterThanOrEqual(5_000);
});

it("reports why it ended, with how long it lived", async () => {
	const socket = fakeSocket();
	const ended = vi.fn();
	const done = runHubViewer(
		socket as unknown as ClientSocket,
		hub().reads,
		"b",
		60_000,
		() => 0,
		ended,
	);
	await vi.advanceTimersByTimeAsync(0);
	socket.drop();
	await done;
	expect(ended).toHaveBeenCalledWith(
		expect.objectContaining({ reason: "client-closed", livedMs: 0 }),
	);
});

it("stops reading while the tab is hidden and reads at once when it is visible again", async () => {
	const socket = fakeSocket();
	const source = hub();
	runHubViewer(socket as unknown as ClientSocket, source.reads, "build-1");
	await vi.advanceTimersByTimeAsync(0);
	socket.receive("hidden");
	const before = source.reads.seq.mock.calls.length;
	await vi.advanceTimersByTimeAsync(5 * USER_HUB_IDLE_POLL_MS);
	expect(source.reads.seq.mock.calls.length).toBe(before);
	source.seq = 4;
	source.changed = { a: { turnStatus: "idle" } } as HubRead["chats"];
	socket.receive("visible");
	await vi.advanceTimersByTimeAsync(0);
	expect(source.reads.seq.mock.calls.length).toBe(before + 1);
	expect(parseHubStateMessage(socket.sent.at(-1) ?? "")).toMatchObject({
		chats: { a: { turnStatus: "idle" } },
	});
	socket.drop();
});

it("reads at once when told its user changed, not at its next poll; ignores that while hidden; lets go of the wake when it ends", async () => {
	const socket = fakeSocket();
	const source = hub();
	let wake: (() => void) | undefined;
	const unsubscribe = vi.fn();
	runHubViewer(
		socket as unknown as ClientSocket,
		source.reads,
		"build-1",
		undefined,
		undefined,
		undefined,
		(onWake) => {
			wake = onWake;
			return unsubscribe;
		},
	);
	await vi.advanceTimersByTimeAsync(0);
	source.seq = 4;
	source.changed = { a: { turnStatus: "completed" } };
	wake?.();
	await vi.advanceTimersByTimeAsync(0);
	expect(parseHubStateMessage(socket.sent.at(-1) ?? "")).toMatchObject({
		chats: { a: { turnStatus: "completed" } },
	});
	// Hidden tabs read nothing until visible again.
	socket.receive("hidden");
	const before = source.reads.seq.mock.calls.length;
	source.seq = 5;
	wake?.();
	await vi.advanceTimersByTimeAsync(0);
	expect(source.reads.seq.mock.calls.length).toBe(before);
	socket.drop();
	expect(unsubscribe).toHaveBeenCalled();
});

it("reads again right after a read in flight when woken during it, so a change pushed meanwhile is not left to the next poll", async () => {
	const socket = fakeSocket();
	const source = hub();
	let wake: (() => void) | undefined;
	let release: (() => void) | undefined;
	let slow = false;
	const slowReads = {
		seq: vi.fn(async () => {
			if (slow) await new Promise<void>((resolve) => (release = resolve));
			return source.seq;
		}),
		read: source.reads.read,
	};
	runHubViewer(
		socket as unknown as ClientSocket,
		slowReads,
		"build-1",
		undefined,
		undefined,
		undefined,
		(onWake) => {
			wake = onWake;
			return () => {};
		},
	);
	await vi.advanceTimersByTimeAsync(0);
	slow = true;
	wake?.();
	await vi.advanceTimersByTimeAsync(0);
	// A change lands while that read is in flight, and a second wake comes.
	source.seq = 9;
	source.changed = { a: { turnStatus: "completed" } };
	wake?.();
	slow = false;
	release?.();
	await vi.advanceTimersByTimeAsync(0);
	expect(parseHubStateMessage(socket.sent.at(-1) ?? "")).toMatchObject({
		chats: { a: { turnStatus: "completed" } },
	});
	socket.drop();
});

it("a page's word that the person is here is noted and answered with what the phones ring for", async () => {
	const socket = fakeSocket();
	const source = hub();
	const here = vi.fn(async () => ({ needsYou: true, finished: false }));
	const done = runHubViewer(
		socket as unknown as ClientSocket,
		{ ...source.reads, here },
		"build-1",
	);
	await vi.advanceTimersByTimeAsync(0);
	const frame = hereFrame({ chatId: "a", needsYou: true, finished: true });
	// Also from a hidden page: the person works in another window.
	socket.receive("hidden");
	socket.receive(frame);
	socket.receive(frame);
	socket.receive("here:nonsense");
	await vi.advanceTimersByTimeAsync(0);
	expect(here).toHaveBeenCalledTimes(1);
	expect(here).toHaveBeenCalledWith({
		chatId: "a",
		needsYou: true,
		finished: true,
	});
	expect(parsePhones(socket.sent.at(-1))).toEqual({
		needsYou: true,
		finished: false,
	});
	here.mockRejectedValueOnce(new Error("database"));
	await vi.advanceTimersByTimeAsync(2_000);
	socket.receive(frame);
	await vi.advanceTimersByTimeAsync(0);
	expect(socket.open).toBe(true);
	socket.drop();
	await done;
});
