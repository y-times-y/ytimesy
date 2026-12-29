import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	openLiveProgress,
	resetLiveProgressSocketOffer,
} from "./live-progress-connection";

const sessionId = "00000000-0000-4000-8000-000000000077";
type Listener = (event: { data: string; lastEventId: string }) => void;
type TestSocket = {
	send: ReturnType<typeof vi.fn<() => void>>;
	close: ReturnType<typeof vi.fn<() => void>>;
	onopen: (() => void) | null;
	onclose: ((event: { code: number }) => void) | null;
	onmessage: ((event: { data: unknown }) => void) | null;
	onerror: (() => void) | null;
};
type TestStream = {
	url: string;
	readyState: number;
	close: ReturnType<typeof vi.fn<() => void>>;
	onopen: (() => void) | null;
	onerror: (() => void) | null;
	addEventListener(name: string, listener: Listener): void;
	listeners: Record<string, Listener>;
};
function fixture() {
	let back: (awayMs: number) => void = () => {};
	const sockets: TestSocket[] = [];
	const streams: TestStream[] = [];
	const onProgress = vi.fn();
	const onPreview = vi.fn();
	const stop = openLiveProgress({
		projectId: "project",
		sessionId,
		location: { protocol: "https:", host: "example.test" },
		onProgress,
		onPreview,
		onOpen: vi.fn(),
		onDrop: vi.fn(),
		watchReturn: (wake) => {
			back = wake;
			return () => {};
		},
		createSocket: () => {
			const socket: TestSocket = {
				send: vi.fn(),
				close: vi.fn(),
				onopen: null,
				onclose: null,
				onmessage: null,
				onerror: null,
			};
			sockets.push(socket);
			return socket;
		},
		createEventSource: (url) => {
			const listeners: Record<string, Listener> = {};
			const stream: TestStream = {
				url,
				readyState: 1,
				close: vi.fn(),
				onopen: null,
				onerror: null,
				addEventListener: (name: string, listener: Listener) => {
					listeners[name] = listener;
				},
				listeners,
			};
			streams.push(stream);
			return stream;
		},
	});
	return {
		sockets,
		streams,
		onProgress,
		onPreview,
		stop,
		/** The person is back after this long away; Infinity: the network changed. */
		back: (awayMs = Number.POSITIVE_INFINITY) => back(awayMs),
	};
}
const progress = {
	sessionId,
	items: [{ id: "alpha", kind: "agentMessage", text: "first" }],
	turnStatus: "running",
	window: { itemsRev: "2", first: 0, end: 1, hidden: [] },
};
const delta = {
	sessionId,
	baseItemsRev: "2",
	window: { itemsRev: "3", first: 0, end: 2 },
	rows: [
		{ position: 1, item: { id: "beta", kind: "agentMessage", text: "second" } },
	],
	queued: [],
	hasOlderItems: false,
	turnStatus: "running",
};
beforeEach(() => {
	vi.useFakeTimers();
	resetLiveProgressSocketOffer();
});
afterEach(() => vi.useRealTimers());
it("merges socket deltas and stops all reconnects when disposed", () => {
	const f = fixture();
	const socket = f.sockets[0];
	socket.onopen?.();
	socket.onmessage?.({ data: JSON.stringify({ revision: "10", progress }) });
	socket.onmessage?.({ data: JSON.stringify({ revision: "11", delta }) });
	expect(f.onProgress.mock.calls[1][1].items).toHaveLength(2);
	f.stop();
	vi.advanceTimersByTime(120000);
	expect(f.sockets).toHaveLength(1);
	expect(socket.close).toHaveBeenCalled();
});
it("falls back to delta-enabled SSE when sockets are not offered", () => {
	const f = fixture();
	f.sockets[0].onclose?.({ code: 4001 });
	const stream = f.streams[0];
	expect(stream.url).toContain("deltas=1");
	stream.listeners.progress({
		lastEventId: "10",
		data: JSON.stringify(progress),
	});
	stream.listeners.delta({ lastEventId: "11", data: JSON.stringify(delta) });
	expect(f.onProgress.mock.calls[1][1].items).toHaveLength(2);
	f.stop();
});
it("reconnects for a full snapshot when a socket delta is missed", () => {
	const f = fixture();
	const socket = f.sockets[0];
	socket.onmessage?.({ data: JSON.stringify({ revision: "11", delta }) });
	expect(f.onProgress).not.toHaveBeenCalled();
	vi.advanceTimersByTime(10000);
	expect(f.sockets.length).toBeGreaterThan(1);
	f.stop();
});
it("hands preview frames over a delivered copy to the page, never as progress", () => {
	const f = fixture();
	const socket = f.sockets[0];
	socket.onopen?.();
	const preview = {
		type: "preview",
		turnId: "22222222-2222-4222-8222-222222222222",
		events: [{ type: "text-delta", id: "cc-0-0", text: "Working on it." }],
	};
	// Before the first snapshot there is nothing to show it in.
	socket.onmessage?.({ data: JSON.stringify(preview) });
	expect(f.onPreview).not.toHaveBeenCalled();
	socket.onmessage?.({ data: JSON.stringify({ revision: "10", progress }) });
	socket.onmessage?.({ data: JSON.stringify(preview) });
	expect(f.onPreview).toHaveBeenCalledWith(preview);
	expect(f.onProgress).toHaveBeenCalledTimes(1);
	// A later delta still applies on the same copy.
	socket.onmessage?.({ data: JSON.stringify({ revision: "11", delta }) });
	expect(f.onProgress.mock.calls[1][1].items).toHaveLength(2);
	f.stop();
});

// 2026-12-28, measured: after a phone changed networks mid-turn the open chat
// stood still for 62 s, its socket dead and nothing asking.
const delivering = (f: ReturnType<typeof fixture>) => {
	const socket = f.sockets.at(-1) as TestSocket;
	socket.onopen?.();
	socket.onmessage?.({ data: JSON.stringify({ revision: "10", progress }) });
	return socket;
};
it("replaces a socket that stopped answering within 20 seconds", () => {
	const f = fixture();
	delivering(f);
	vi.advanceTimersByTime(20_000);
	// The first reconnect waits half a second (with jitter).
	vi.advanceTimersByTime(1_000);
	expect(f.sockets).toHaveLength(2);
	f.stop();
});
it("keeps a quiet socket that answers its pings", () => {
	const f = fixture();
	const socket = delivering(f);
	socket.send.mockImplementation(() => {
		setTimeout(() => socket.onmessage?.({ data: "pong" }), 3_000);
	});
	vi.advanceTimersByTime(10 * 60_000);
	expect(f.sockets).toHaveLength(1);
	f.stop();
});
it("gives a first copy on a slow line its time", () => {
	const f = fixture();
	f.sockets[0].onopen?.();
	vi.advanceTimersByTime(60_000);
	expect(f.sockets).toHaveLength(1);
	f.stop();
});
it("asks at once when the network changed, and reconnects after 5 silent seconds", () => {
	const f = fixture();
	const socket = delivering(f);
	f.back();
	expect(socket.send).toHaveBeenCalledWith("ping");
	vi.advanceTimersByTime(5_000);
	expect(f.sockets).toHaveLength(2);
	f.stop();
});
it("leaves an answering socket alone when the person comes back", () => {
	const f = fixture();
	const socket = delivering(f);
	f.back(60_000);
	socket.onmessage?.({ data: "pong" });
	vi.advanceTimersByTime(5_000);
	expect(f.sockets).toHaveLength(1);
	// A glance at another tab asks nothing.
	socket.send.mockClear();
	f.back(2_000);
	expect(socket.send).not.toHaveBeenCalled();
	f.stop();
});
it("reconnects at once on a return instead of waiting out its delay", () => {
	const f = fixture();
	f.sockets[0].onclose?.({ code: 1006 });
	expect(f.sockets).toHaveLength(1);
	f.back(0);
	expect(f.sockets).toHaveLength(2);
	f.stop();
});
it("goes back to the socket when the network returns after failures sent it to the stream", () => {
	const f = fixture();
	f.sockets[0].onclose?.({ code: 1006 });
	vi.advanceTimersByTime(2_000);
	f.sockets[1].onclose?.({ code: 1006 });
	expect(f.streams).toHaveLength(1);
	vi.advanceTimersByTime(4_000);
	f.back();
	expect(f.streams[0].close).toHaveBeenCalled();
	expect(f.sockets).toHaveLength(3);
	f.stop();
});
it("starts again a connection that was still opening on the old network", () => {
	const f = fixture();
	vi.advanceTimersByTime(4_000);
	f.back();
	expect(f.sockets[0].close).toHaveBeenCalled();
	expect(f.sockets).toHaveLength(2);
	// The same return told twice (online, then visible) starts nothing more.
	f.back(60_000);
	expect(f.sockets).toHaveLength(2);
	f.stop();
});
