import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BACKGROUND_TURN_POLL_MS } from "#/domain/harness-access";
import { LIVE_SOCKET_CLOSE } from "#/domain/live-progress-socket";
import type { SessionTurnStatus } from "#/domain/session-item";
import { hubStateMessage, USER_HUB_PING_MS } from "#/domain/user-hub";
import {
	backgroundTurnPollIntervalMs,
	HUB_PROBE_AFTER_AWAY_MS,
	HUB_PROBE_REPLY_MS,
	hubReadsToMake,
	openUserHub,
} from "./user-hub-connection";

describe("backgroundTurnPollIntervalMs", () => {
	it("polls exactly as before without the hub, never with it", () => {
		expect(backgroundTurnPollIntervalMs(false)).toBe(BACKGROUND_TURN_POLL_MS);
		expect(backgroundTurnPollIntervalMs(true)).toBe(false);
	});
});

describe("hubReadsToMake: the open chat (a wake starts its turn with nothing open)", () => {
	const idleOpen = {
		sidebarStatuses: new Map<string, SessionTurnStatus | undefined>([
			["y2", "completed"],
		]),
		backgroundChatIds: [] as string[],
		openChatId: "y2",
		openChatStatus: "completed" as SessionTurnStatus,
	};
	it("reads the open chat when the hub says its turn started and the page shows it idle (a crew wake)", () => {
		expect(
			hubReadsToMake({
				...idleOpen,
				message: { type: "state", chats: { y2: { turnStatus: "running" } } },
			}),
		).toEqual({ reads: [], refreshList: false, readOpenChat: true });
	});
	it("reads it when the hub says it settled and the page still shows it running (a stream that missed the end)", () => {
		expect(
			hubReadsToMake({
				...idleOpen,
				openChatStatus: "running",
				message: { type: "state", chats: { y2: { turnStatus: "completed" } } },
			}),
		).toEqual({ reads: [], refreshList: false, readOpenChat: true });
	});
	it("reads nothing while the page and the hub agree", () => {
		expect(
			hubReadsToMake({
				...idleOpen,
				openChatStatus: "running",
				message: { type: "state", chats: { y2: { turnStatus: "running" } } },
			}),
		).toMatchObject({ readOpenChat: false });
	});
	it("on a reconnect's whole map, catches a turn that started while no socket listened", () => {
		expect(
			hubReadsToMake({
				...idleOpen,
				message: {
					type: "state",
					full: true,
					chats: { y2: { turnStatus: "running" } },
				},
			}),
		).toMatchObject({ readOpenChat: true });
	});
	it("a hub that does not know the open chat says nothing about it", () => {
		expect(
			hubReadsToMake({
				...idleOpen,
				message: { type: "state", full: true, chats: {} },
			}),
		).toMatchObject({ readOpenChat: false });
	});
});

describe("hubReadsToMake", () => {
	const sidebar = new Map<string, SessionTurnStatus | undefined>([
		["bg", "running"],
		["bg2", "running"],
		["idle", "completed"],
		["open", "running"],
	]);
	const base = {
		sidebarStatuses: sidebar,
		backgroundChatIds: ["bg", "bg2"],
		openChatId: "open",
	};
	it("reads a background chat once its turn settles", () => {
		expect(
			hubReadsToMake({
				...base,
				message: { type: "state", chats: { bg: { turnStatus: "completed" } } },
			}),
		).toEqual({ reads: ["bg"], refreshList: true, readOpenChat: false });
	});
	it("reads the chat list when a chat the sidebar shows running settles (finished, needs you)", () => {
		expect(
			hubReadsToMake({
				...base,
				backgroundChatIds: [],
				message: { type: "state", chats: { bg2: { turnStatus: "completed" } } },
			}),
		).toEqual({ reads: [], refreshList: true, readOpenChat: false });
	});
	it("reads the chat list when an idle chat starts running", () => {
		expect(
			hubReadsToMake({
				...base,
				message: { type: "state", chats: { idle: { turnStatus: "running" } } },
			}),
		).toEqual({ reads: [], refreshList: true, readOpenChat: false });
	});
	it("leaves the open chat and chats outside the sidebar alone", () => {
		expect(
			hubReadsToMake({
				...base,
				message: {
					type: "state",
					chats: {
						open: { turnStatus: "completed" },
						elsewhere: { turnStatus: "running" },
					},
				},
			}),
		).toEqual({ reads: [], refreshList: false, readOpenChat: false });
	});
	it("on a whole map, reads background chats it does not show running", () => {
		expect(
			hubReadsToMake({
				...base,
				message: {
					type: "state",
					full: true,
					chats: { bg: { turnStatus: "running" } },
				},
			}),
		).toEqual({ reads: ["bg2"], refreshList: false, readOpenChat: false });
	});
	it("a change alone does not read chats it does not mention", () => {
		expect(
			hubReadsToMake({
				...base,
				message: { type: "state", chats: {} },
			}),
		).toEqual({ reads: [], refreshList: false, readOpenChat: false });
	});
});

class FakeSocket {
	sent: string[] = [];
	closed = false;
	onopen: (() => void) | null = null;
	onmessage: ((event: { data: unknown }) => void) | null = null;
	onclose: ((event: { code: number }) => void) | null = null;
	onerror: (() => void) | null = null;
	send(data: string) {
		this.sent.push(data);
	}
	close() {
		this.closed = true;
	}
}

describe("openUserHub", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());
	const location = { protocol: "https:", host: "example.test" };
	function harness() {
		const sockets: FakeSocket[] = [];
		const events: string[] = [];
		const close = openUserHub({
			location,
			createSocket: (url) => {
				expect(url).toBe("wss://example.test/api/user/live");
				const socket = new FakeSocket();
				sockets.push(socket);
				return socket;
			},
			onState: (message) =>
				events.push(`state:${message.full ? "full" : "change"}`),
			onOpen: () => events.push("open"),
			onDrop: () => events.push("drop"),
		});
		return { sockets, events, close };
	}

	it("opens on the whole map, then passes changes", () => {
		const { sockets, events } = harness();
		sockets[0].onopen?.();
		sockets[0].onmessage?.({ data: hubStateMessage({}, true) });
		sockets[0].onmessage?.({
			data: hubStateMessage({ a: { turnStatus: "running" } }),
		});
		expect(events).toEqual(["open", "state:full", "state:change"]);
	});

	it("pings every 120 seconds", () => {
		const { sockets } = harness();
		sockets[0].onopen?.();
		vi.advanceTimersByTime(USER_HUB_PING_MS - 1);
		expect(sockets[0].sent).toEqual([]);
		vi.advanceTimersByTime(1);
		expect(sockets[0].sent).toEqual(["ping"]);
	});

	it("drops and reconnects with a resync after a delivering socket closes", () => {
		const { sockets, events } = harness();
		sockets[0].onmessage?.({ data: hubStateMessage({}, true) });
		sockets[0].onclose?.({ code: 1006 });
		expect(events).toEqual(["open", "state:full", "drop"]);
		vi.advanceTimersByTime(20_000);
		expect(sockets).toHaveLength(2);
		sockets[1].onmessage?.({ data: hubStateMessage({}, true) });
		expect(events.slice(3)).toEqual(["open", "state:full"]);
	});

	it("never gives up: after any number of failed sockets it keeps retrying with backoff (at most 30 s apart)", () => {
		const { sockets } = harness();
		for (let index = 0; index < 12; index++) {
			sockets[index]?.onclose?.({ code: 1006 });
			// The longest wait is the 30 s cap plus a quarter of jitter.
			vi.advanceTimersByTime(38_000);
		}
		expect(sockets.length).toBeGreaterThanOrEqual(12);
	});

	it("retries at once when the person comes back (visible, focus, online), however briefly they were away", () => {
		const sockets: FakeSocket[] = [];
		let wake: (awayMs: number) => void = () => {};
		openUserHub({
			location,
			createSocket: () => {
				const socket = new FakeSocket();
				sockets.push(socket);
				return socket;
			},
			onState: () => {},
			onOpen: () => {},
			onDrop: () => {},
			watchReturn: (next) => {
				wake = next;
				return () => {};
			},
		});
		for (let index = 0; index < 4; index++) {
			sockets[index]?.onclose?.({ code: 1006 });
			vi.advanceTimersByTime(35_000);
		}
		const before = sockets.length;
		sockets[before - 1]?.onclose?.({ code: 1006 });
		wake(500);
		expect(sockets).toHaveLength(before + 1);
	});

	it("'Retry now' connects at once and starts the backoff over", () => {
		const sockets: FakeSocket[] = [];
		const close = openUserHub({
			location,
			createSocket: () => {
				const socket = new FakeSocket();
				sockets.push(socket);
				return socket;
			},
			onState: () => {},
			onOpen: () => {},
			onDrop: () => {},
		});
		sockets[0]?.onclose?.({ code: 1006 });
		expect(sockets).toHaveLength(1);
		close.retryNow();
		expect(sockets).toHaveLength(2);
	});

	it("stops when the server does not offer it", () => {
		const { sockets } = harness();
		sockets[0].onclose?.({ code: LIVE_SOCKET_CLOSE.notOffered });
		vi.advanceTimersByTime(60_000);
		expect(sockets).toHaveLength(1);
	});

	it("closing it for good stops reconnects", () => {
		const { sockets, close } = harness();
		sockets[0].onmessage?.({ data: hubStateMessage({}, true) });
		close();
		expect(sockets[0].closed).toBe(true);
		vi.advanceTimersByTime(60_000);
		expect(sockets).toHaveLength(1);
	});

	describe("coming back to a tab that was away", () => {
		function awayHarness() {
			const sockets: FakeSocket[] = [];
			const events: string[] = [];
			let wake: (awayMs: number) => void = () => {};
			openUserHub({
				location,
				createSocket: () => {
					const socket = new FakeSocket();
					sockets.push(socket);
					return socket;
				},
				onState: (message) =>
					events.push(`state:${message.full ? "full" : "change"}`),
				onOpen: () => events.push("open"),
				onDrop: () => events.push("drop"),
				watchReturn: (handler) => {
					wake = handler;
					return () => {};
				},
			});
			const deliver = (socket: FakeSocket) => {
				socket.onopen?.();
				socket.onmessage?.({ data: hubStateMessage({}, true) });
			};
			return { sockets, events, deliver, wake: (ms: number) => wake(ms) };
		}

		it("asks a socket that was open for an answer, and keeps it when it answers", () => {
			const { sockets, events, deliver, wake } = awayHarness();
			deliver(sockets[0]);
			wake(HUB_PROBE_AFTER_AWAY_MS);
			expect(sockets[0].sent).toEqual(["ping"]);
			sockets[0].onmessage?.({ data: "pong" });
			vi.advanceTimersByTime(HUB_PROBE_REPLY_MS + 1);
			expect(sockets).toHaveLength(1);
			expect(events).toEqual(["open", "state:full"]);
		});

		it("reconnects at once when the socket slept through the absence", () => {
			const { sockets, events, deliver, wake } = awayHarness();
			deliver(sockets[0]);
			wake(HUB_PROBE_AFTER_AWAY_MS + 60_000);
			vi.advanceTimersByTime(HUB_PROBE_REPLY_MS + 1);
			expect(events).toEqual(["open", "state:full", "drop"]);
			vi.advanceTimersByTime(2_000);
			expect(sockets).toHaveLength(2);
			deliver(sockets[1]);
			// The whole map of the new socket is what re-reads what was missed.
			expect(events.slice(3)).toEqual(["open", "state:full"]);
		});

		it("does nothing for a short absence", () => {
			const { sockets, deliver, wake } = awayHarness();
			deliver(sockets[0]);
			wake(HUB_PROBE_AFTER_AWAY_MS - 1);
			expect(sockets[0].sent).toEqual([]);
		});

		it("connects now when a reconnect was waiting on a slowed timer", () => {
			const { sockets, deliver, wake } = awayHarness();
			deliver(sockets[0]);
			sockets[0].onclose?.({ code: 1006 });
			expect(sockets).toHaveLength(1);
			wake(Number.POSITIVE_INFINITY);
			expect(sockets).toHaveLength(2);
		});
	});
});
