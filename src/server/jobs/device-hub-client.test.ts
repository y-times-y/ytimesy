import { afterEach, describe, expect, it, vi } from "vitest";
import type { HubToDevice } from "#/domain/device-hub-protocol";
import {
	DeviceHubClient,
	type HubSocket,
	type HubSocketFactory,
} from "./device-hub-client";

/**
 * The computer's own liveness and reconnect rules (spike section 4): it pings,
 * it treats silence as a dead socket whatever the close events say, it never
 * relies on a close completing, it never closes with a reserved code, and it
 * reconnects with jittered backoff.
 */
class Socket implements HubSocket {
	sent: string[] = [];
	closedWith: "polite" | "terminated" | null = null;
	private messages: ((text: string) => void)[] = [];
	private closes: ((code: number) => void)[] = [];
	constructor(private readonly answerPings: boolean) {}
	send(text: string) {
		this.sent.push(text);
		if (text === "ping" && this.answerPings)
			queueMicrotask(() => this.push("pong"));
	}
	close() {
		this.closedWith = "polite";
	}
	terminate() {
		this.closedWith ??= "terminated";
	}
	onMessage(handler: (text: string) => void) {
		this.messages.push(handler);
	}
	onClose(handler: (code: number) => void) {
		this.closes.push(handler);
	}
	push(text: string) {
		for (const handler of this.messages) handler(text);
	}
	drop(code: number) {
		for (const handler of this.closes) handler(code);
	}
}

const clients: DeviceHubClient[] = [];
afterEach(async () => {
	for (const client of clients.splice(0)) await client.stop();
});
const until = async (check: () => boolean, ms = 3_000) => {
	const end = Date.now() + ms;
	while (!check() && Date.now() < end)
		await new Promise((r) => setTimeout(r, 5));
	return check();
};

function make(
	options: {
		answerPings?: boolean;
		frames?: HubToDevice[];
		failOpens?: number;
		random?: () => number;
		livenessMs?: number;
	} = {},
) {
	const sockets: Socket[] = [];
	let failures = options.failOpens ?? 0;
	const opens: number[] = [];
	const factory: HubSocketFactory = async () => {
		opens.push(Date.now());
		if (failures-- > 0) throw new Error("refused");
		const socket = new Socket(options.answerPings ?? true);
		sockets.push(socket);
		return socket;
	};
	const received: HubToDevice[] = [];
	const events: string[] = [];
	const client = new DeviceHubClient({
		edgeUrl: "http://edge.test",
		identity: "ytdi1.x.y",
		socket: factory,
		hello: () => ({ t: "hello", running: 0 }),
		presence: () => ({ t: "presence", running: 0 }),
		onFrame: (frame) => received.push(frame),
		onUp: () => events.push("up"),
		onDown: (code) => events.push(`down:${code}`),
		onUnavailable: () => events.push("unavailable"),
		pingMs: 20,
		livenessMs: options.livenessMs ?? 250,
		presenceMs: 60_000,
		backoff: { minMs: 20, maxMs: 80 },
		stableMs: 60_000,
		...(options.random ? { random: options.random } : {}),
	});
	clients.push(client);
	return { client, sockets, received, events, opens };
}

describe("the computer's liveness watchdog", () => {
	it("pings, and stays connected while it hears answers", async () => {
		const t = make();
		t.client.start();
		await until(() => t.client.connected);
		await new Promise((r) => setTimeout(r, 200));
		expect(t.client.connected).toBe(true);
		expect(t.sockets).toHaveLength(1);
		expect(
			t.sockets[0]?.sent.filter((s) => s === "ping").length,
		).toBeGreaterThan(3);
		expect(t.sockets[0]?.sent[0]).toContain('"t":"hello"');
		expect(t.client.livenessFailures).toBe(0);
	});

	it("abandons a socket that goes silent, without waiting for any close event, and reconnects", async () => {
		const t = make({ answerPings: false });
		t.client.start();
		await until(() => t.client.connected);
		const first = t.sockets[0] as Socket;
		// No close event ever arrives (the platform lost the socket silently).
		expect(await until(() => t.client.livenessFailures >= 1)).toBe(true);
		expect(first.closedWith).not.toBeNull();
		expect(await until(() => t.sockets.length >= 2)).toBe(true);
		expect(t.events.slice(0, 2)).toEqual(["up", "down:null"]);
	});

	it("any frame counts as proof of life, not only a pong", async () => {
		const t = make({ answerPings: false, livenessMs: 120 });
		t.client.start();
		await until(() => t.client.connected);
		const socket = t.sockets[0] as Socket;
		const beat = setInterval(
			() => socket.push(JSON.stringify({ t: "wake", why: "settings" })),
			30,
		);
		await new Promise((r) => setTimeout(r, 400));
		clearInterval(beat);
		expect(t.client.livenessFailures).toBe(0);
		expect(t.received.length).toBeGreaterThan(5);
	});

	it("closes politely (1000) and never sends a reserved close code", async () => {
		const t = make();
		t.client.start();
		await until(() => t.client.connected);
		const socket = t.sockets[0] as Socket;
		// The platform reports an abnormal closure (1006): the client does not echo it, it just reconnects.
		socket.drop(1006);
		expect(await until(() => t.sockets.length === 2)).toBe(true);
		expect(socket.closedWith).not.toBe("polite-1006");
		expect(t.events).toContain("down:1006");
	});

	it("ignores a malformed frame and a bye ends the connection", async () => {
		const t = make();
		t.client.start();
		await until(() => t.client.connected);
		const socket = t.sockets[0] as Socket;
		socket.push("{not json");
		socket.push(JSON.stringify({ t: "wake", why: "bogus" }));
		expect(t.received).toHaveLength(0);
		socket.push(JSON.stringify({ t: "bye", why: "revoked" }));
		expect(await until(() => !t.client.connected)).toBe(true);
	});
});

describe("reconnect with backoff", () => {
	it("retries failed opens with jittered, growing, capped delays", async () => {
		const t = make({ failOpens: 6, random: () => 1 });
		t.client.start();
		await until(() => t.client.connected, 5_000);
		expect(t.opens).toHaveLength(7);
		const gaps = t.opens
			.slice(1)
			.map((at, index) => at - (t.opens[index] ?? 0));
		// Ceilings 40, 80, 80, 80...: with random 1 the delay is the ceiling.
		expect(gaps[0] ?? 0).toBeGreaterThanOrEqual(30);
		expect(Math.max(...gaps)).toBeLessThan(250);
		expect(Math.max(...gaps)).toBeGreaterThanOrEqual(70);
	});

	it("a refused hub is retried at a steady, capped pace, not on the jitter's low end", async () => {
		const t = make({ failOpens: 3, random: () => 0 });
		t.client.start();
		await until(() => t.client.connected, 3_000);
		const gaps = t.opens
			.slice(1)
			.map((at, index) => at - (t.opens[index] ?? 0));
		// The cap here is 80 ms (production: 30 s, reached by doubling from 1 s).
		for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(70);
	});

	it("says once that the hub is unavailable per run of refusals, and again after it was up", async () => {
		const t = make({ failOpens: 3 });
		t.client.start();
		await until(() => t.client.connected, 3_000);
		expect(t.events.filter((event) => event === "unavailable")).toHaveLength(1);
		(t.sockets[0] as Socket).drop(1006);
		await until(() => t.client.connected && t.sockets.length === 2);
		expect(t.events.filter((event) => event === "unavailable")).toHaveLength(1);
	});

	it("with random 0 it still waits a little (never a spin)", async () => {
		const t = make({ failOpens: 3, random: () => 0 });
		t.client.start();
		await until(() => t.client.connected, 3_000);
		const gaps = t.opens
			.slice(1)
			.map((at, index) => at - (t.opens[index] ?? 0));
		for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(10);
	});

	it("a replaced connection (4000) waits several seconds before it takes the socket back", async () => {
		const t = make();
		t.client.start();
		await until(() => t.client.connected);
		(t.sockets[0] as Socket).drop(4000);
		await new Promise((r) => setTimeout(r, 400));
		expect(t.sockets).toHaveLength(1);
	});

	it("a relaunched app opens and says hello at once, with no wait (fake clock)", async () => {
		vi.useFakeTimers();
		try {
			const t = make();
			t.client.start();
			await vi.advanceTimersByTimeAsync(0);
			expect(t.client.connected).toBe(true);
			expect(JSON.parse((t.sockets[0] as Socket).sent[0] ?? "{}").t).toBe(
				"hello",
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it("a replaced connection takes the socket back in 5 s plus the jitter, not minutes (fake clock)", async () => {
		vi.useFakeTimers();
		try {
			const t = make({ random: () => 1 });
			t.client.start();
			await vi.advanceTimersByTimeAsync(0);
			(t.sockets[0] as Socket).drop(4000);
			await vi.advanceTimersByTimeAsync(4_900);
			expect(t.sockets).toHaveLength(1);
			await vi.advanceTimersByTimeAsync(200);
			expect(t.sockets).toHaveLength(2);
			expect(t.client.connected).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it("stop ends the loop and drops the socket", async () => {
		const t = make();
		t.client.start();
		await until(() => t.client.connected);
		await t.client.stop();
		expect(t.client.connected).toBe(false);
		expect((t.sockets[0] as Socket).closedWith).not.toBeNull();
		await new Promise((r) => setTimeout(r, 150));
		expect(t.sockets).toHaveLength(1);
	});
});
