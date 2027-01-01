import { afterEach, describe, expect, it } from "vitest";
import {
	DEVICE_INBOX_ACK_PATH,
	DEVICE_INBOX_PATH,
	type HubToDevice,
} from "#/domain/device-hub-protocol";
import {
	generateSealingKey,
	sealedContext,
	sealToPublicKey,
	toBase64Url,
} from "#/domain/sealed-box";
import { FAKE_DEVICE, FAKE_TURN, fakeEdge } from "../edge/turn-box-fake-edge";
import type { HubSocket, HubSocketFactory } from "./device-hub-client";
import { denyAllApprovals } from "./device-live-reads";
import { startDeviceRunner } from "./device-runner";
import { DeviceEdgeClient } from "./turn-box-client";

/**
 * The computer's connection to the hub, in the runner: the server's push
 * (a wake frame) makes it claim at once; a missed push, a down socket or a
 * restart are covered by the HTTP claim, which is unchanged (identity,
 * per-turn grant, single use). The turn itself fails here (no logins, no
 * database); these tests are about who claims what, and when.
 */
const EDGE = "http://edge.test";
type Edge = Awaited<ReturnType<typeof fakeEdge>>;
const TURN_ID = "55555555-5555-4555-8555-555555555555";
const queuedTurn = (edge: Edge, id = TURN_ID) =>
	edge.deviceQueue.push({
		...edge.row,
		id,
		state: "queued",
		device_id: FAKE_DEVICE,
	} as never);
const until = async (check: () => boolean, ms = 3_000) => {
	const end = Date.now() + ms;
	while (!check() && Date.now() < end)
		await new Promise((r) => setTimeout(r, 10));
	return check();
};

class FakeSocket implements HubSocket {
	sent: string[] = [];
	closed = false;
	private messages: ((text: string) => void)[] = [];
	private closes: ((code: number) => void)[] = [];
	send(text: string) {
		this.sent.push(text);
	}
	close() {
		this.closed = true;
	}
	terminate() {
		this.closed = true;
	}
	onMessage(handler: (text: string) => void) {
		this.messages.push(handler);
	}
	onClose(handler: (code: number) => void) {
		this.closes.push(handler);
	}
	push(frame: HubToDevice | "pong") {
		const text = typeof frame === "string" ? frame : JSON.stringify(frame);
		for (const handler of this.messages) handler(text);
	}
	drop(code = 1006) {
		for (const handler of this.closes) handler(code);
	}
	frames() {
		return this.sent
			.filter((text) => text !== "ping")
			.map((text) => JSON.parse(text) as { t: string; [key: string]: unknown });
	}
}

function fakeHub(options: { refuse?: boolean } = {}) {
	const sockets: FakeSocket[] = [];
	let refuse = options.refuse ?? false;
	const factory: HubSocketFactory = async () => {
		if (refuse) throw new Error("hub unavailable");
		const socket = new FakeSocket();
		sockets.push(socket);
		return socket;
	};
	return {
		sockets,
		factory,
		setRefuse: (value: boolean) => {
			refuse = value;
		},
		current: () => sockets.at(-1),
	};
}

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const stop of stops.splice(0)) await stop();
});
const start = (
	edge: Edge,
	hub: ReturnType<typeof fakeHub> | null,
	extra: {
		pollMs?: number;
		registerMs?: number;
		onState?: (state: { status: string }) => void;
	} = {},
) => {
	const runner = startDeviceRunner({
		edgeUrl: EDGE,
		identity: edge.deviceIdentity,
		logins: { apiKey: async () => null, saveLogin: async () => undefined },
		allowed: () => false,
		fetch: edge.fetchEdge,
		now: () => edge.state.now,
		pollMs: extra.pollMs ?? 600_000,
		...(extra.registerMs ? { registerMs: extra.registerMs } : {}),
		...(hub
			? {
					hub: {
						socket: hub.factory,
						backoff: { minMs: 20, maxMs: 100 },
						pingMs: 60_000,
						livenessMs: 120_000,
					},
				}
			: {}),
		...(extra.onState ? { onState: extra.onState } : {}),
	});
	stops.push(() => runner.stop());
	return runner;
};

describe("a renewed identity", () => {
	it("is taken in place: the next connection and the next call present it, and the runner stays", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		const connected: string[] = [];
		const called: string[] = [];
		const sockets: FakeSocket[] = [];
		const runner = startDeviceRunner({
			edgeUrl: EDGE,
			identity: edge.deviceIdentity,
			logins: { apiKey: async () => null, saveLogin: async () => undefined },
			allowed: () => false,
			fetch: (url, init) => {
				called.push(new Headers(init?.headers).get("authorization") ?? "");
				return edge.fetchEdge(url, init);
			},
			now: () => edge.state.now,
			pollMs: 600_000,
			hub: {
				socket: async (_url, identity) => {
					connected.push(identity);
					const socket = new FakeSocket();
					sockets.push(socket);
					return socket;
				},
				backoff: { minMs: 20, maxMs: 100 },
				pingMs: 60_000,
				livenessMs: 120_000,
			},
		});
		stops.push(() => runner.stop());
		expect(await until(() => runner.hubConnected())).toBe(true);
		expect(connected).toEqual([edge.deviceIdentity]);

		runner.renewIdentity("ytdi1.renewed.sig");
		await runner.moveStep({} as never).catch(() => undefined);
		expect(called.at(-1)).toBe("Bearer ytdi1.renewed.sig");
		sockets[0]?.drop();
		expect(await until(() => connected.length > 1)).toBe(true);
		expect(connected[1]).toBe("ytdi1.renewed.sig");
	});
});

describe("sealed messages waiting at the server", () => {
	it("are pulled one pull at a time, and a wake during a pull is not lost", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		const hub = fakeHub();
		const sealing = await generateSealingKey();
		const CHAT = FAKE_TURN.session_id;
		const row = async (messageId: string) => ({
			id: crypto.randomUUID(),
			chatId: CHAT,
			messageId,
			sealed: toBase64Url(
				await sealToPublicKey(
					sealing.publicKey,
					new TextEncoder().encode(messageId),
					sealedContext(FAKE_DEVICE, CHAT, messageId),
				),
			),
			recipientKey: sealing.publicKey,
			createdAt: new Date().toISOString(),
		});
		let waiting = [await row("first")];
		const second = await row("second");
		const events: string[] = [];
		let pulls = 0;
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		const runner = startDeviceRunner({
			edgeUrl: EDGE,
			identity: edge.deviceIdentity,
			logins: { apiKey: async () => null, saveLogin: async () => undefined },
			allowed: () => false,
			fetch: async (url, init) => {
				const path = new URL(String(url)).pathname;
				if (path === DEVICE_INBOX_PATH) {
					pulls++;
					const messages = [...waiting];
					// The connect's own pull has read the list and is still on its way.
					if (pulls === 1) await held;
					return Response.json({ messages });
				}
				if (path === DEVICE_INBOX_ACK_PATH) {
					const { ids } = JSON.parse(String(init?.body)) as { ids: string[] };
					for (const id of ids)
						events.push(
							`ack ${waiting.find((message) => message.id === id)?.messageId}`,
						);
					waiting = waiting.filter((message) => !ids.includes(message.id));
					return Response.json({ ok: true });
				}
				return edge.fetchEdge(url, init);
			},
			now: () => edge.state.now,
			pollMs: 600_000,
			hub: {
				socket: hub.factory,
				backoff: { minMs: 20, maxMs: 100 },
				pingMs: 60_000,
				livenessMs: 120_000,
				publicKey: () => sealing.publicKey,
				inbox: {
					keys: () => [sealing],
					store: async (message) => {
						events.push(`store ${message.messageId}`);
					},
				},
			},
		});
		stops.push(() => runner.stop());
		expect(await until(() => pulls === 1)).toBe(true);
		// A message arrives now, and the server says so twice.
		waiting.push(second);
		hub.current()?.push({ t: "wake", why: "inbox" });
		hub.current()?.push({ t: "wake", why: "inbox" });
		await new Promise((r) => setTimeout(r, 50));
		expect(pulls).toBe(1);
		release();
		expect(await until(() => events.includes("ack second"))).toBe(true);
		expect(events).toEqual([
			"store first",
			"ack first",
			"store second",
			"ack second",
		]);
		expect(pulls).toBe(2);
	});
});

describe("what the computer offers", () => {
	// The hub skips a write that equals its last one (of an earlier launch), so
	// the HTTP heartbeat's older list must never be the last word.
	const offering = async (hold: boolean, hubDown = false) => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		const hub = fakeHub({ refuse: hubDown });
		const heard: string[] = [];
		let release = () => {};
		const held = hold
			? new Promise<void>((resolve) => {
					release = resolve;
				})
			: Promise.resolve();
		let providers = ["anthropic"];
		let asked = 0;
		const runner = startDeviceRunner({
			edgeUrl: EDGE,
			identity: edge.deviceIdentity,
			logins: { apiKey: async () => null, saveLogin: async () => undefined },
			allowed: () => false,
			capabilities: () => ({ providers }) as never,
			fetch: async (url, init) => {
				if (String(url).includes("register")) {
					asked++;
					if (asked === 1) await held;
					heard.push(
						JSON.parse(String(init?.body)).capabilities.providers.join(),
					);
				}
				return edge.fetchEdge(url, init);
			},
			now: () => edge.state.now,
			pollMs: 600_000,
			hub: { socket: hub.factory, pingMs: 60_000, livenessMs: 120_000 },
		});
		stops.push(() => runner.stop());
		if (!hubDown) expect(await until(() => runner.hubConnected())).toBe(true);
		if (hold) expect(await until(() => asked === 1)).toBe(true);
		return {
			heard,
			release,
			change: () => {
				providers = ["anthropic", "claude-code"];
				runner.refresh();
			},
			runner,
		};
	};

	it("is reported again over HTTP when it changed after the first heartbeat, also with the connection up", async () => {
		const { heard, change, runner } = await offering(false);
		expect(await until(() => heard.length === 1)).toBe(true);
		await new Promise((r) => setTimeout(r, 50));
		change();
		expect(await until(() => heard.length === 2)).toBe(true);
		expect(heard).toEqual(["anthropic", "anthropic,claude-code"]);
		runner.refresh();
		await new Promise((r) => setTimeout(r, 100));
		expect(heard).toHaveLength(2);
	});

	for (const hubDown of [false, true])
		it(`is reported again after a slow first heartbeat it changed under, never beside it (connection ${hubDown ? "down" : "up"})`, async () => {
			const { heard, change, release } = await offering(true, hubDown);
			change();
			await new Promise((r) => setTimeout(r, 100));
			release();
			expect(await until(() => heard.length === 2)).toBe(true);
			await new Promise((r) => setTimeout(r, 100));
			expect(heard).toEqual(["anthropic", "anthropic,claude-code"]);
		});

	it("is not reported by a runner replaced at once: its older list could land after the next runner's", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		const runner = start(edge, null);
		await runner.stop();
		await new Promise((r) => setTimeout(r, 600));
		expect(edge.calls).not.toContain("device-register");
	});
});

describe("the push over the standing connection", () => {
	it("says hello with what the computer offers, and a wake makes it claim at once (the poll is ten minutes away)", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		const hub = fakeHub();
		const runner = start(edge, hub);
		expect(await until(() => hub.current() !== undefined)).toBe(true);
		const socket = hub.current() as FakeSocket;
		expect(await until(() => socket.frames().length > 0)).toBe(true);
		expect(socket.frames()[0]).toMatchObject({ t: "hello", running: 0 });
		expect(await until(() => runner.hubConnected())).toBe(true);
		// The first claim (at connect) found nothing; now a turn is queued and pushed.
		await until(() => edge.calls.includes("device-claim"));
		const before = edge.calls.filter((c) => c === "device-claim").length;
		queuedTurn(edge);
		socket.push({ t: "wake", why: "turn" });
		expect(await until(() => edge.deviceQueue.length === 0)).toBe(true);
		expect(
			edge.calls.filter((c) => c === "device-claim").length,
		).toBeGreaterThan(before);
	});

	it("claims what waited while the socket was down, at the moment it is up (a push is not repeated)", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		queuedTurn(edge);
		const hub = fakeHub();
		start(edge, hub);
		expect(await until(() => edge.deviceQueue.length === 0)).toBe(true);
	});

	it("a push that arrives twice for one turn claims it once", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		const hub = fakeHub();
		start(edge, hub);
		await until(() => hub.current() !== undefined);
		const socket = hub.current() as FakeSocket;
		await until(() => edge.calls.includes("device-claim"));
		queuedTurn(edge);
		socket.push({ t: "wake", why: "turn" });
		socket.push({ t: "wake", why: "turn" });
		expect(await until(() => edge.deviceQueue.length === 0)).toBe(true);
		// Two claims at the same time (the edge's own check is single use): one gets the turn.
		const device = new DeviceEdgeClient({
			edgeUrl: EDGE,
			identity: edge.deviceIdentity,
			fetch: edge.fetchEdge,
			now: () => edge.state.now,
		});
		queuedTurn(edge, "66666666-6666-4666-8666-666666666666");
		const claims = await Promise.all([device.claim(), device.claim()]);
		expect(claims.filter(Boolean)).toHaveLength(1);
	});

	it("the HTTP heartbeat rests while the socket is up (presence travels on it) and resumes when it drops", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		const hub = fakeHub();
		const runner = start(edge, hub, { registerMs: 40 });
		await until(() => runner.hubConnected());
		const registers = () =>
			edge.calls.filter((c) => c === "device-register").length;
		// The first one goes a moment after the start, whatever the socket does.
		expect(await until(() => registers() === 1)).toBe(true);
		const atStart = registers();
		await new Promise((r) => setTimeout(r, 300));
		expect(registers()).toBe(atStart);
		// A change to what the computer offers goes over the socket, not HTTP.
		runner.refresh();
		const socket = hub.current() as FakeSocket;
		expect(socket.frames().some((f) => f.t === "presence")).toBe(true);
		expect(registers()).toBe(atStart);
		// The socket drops (and the hub is unreachable): the heartbeat is back.
		hub.setRefuse(true);
		socket.drop(1006);
		expect(await until(() => registers() > atStart)).toBe(true);
	});
});

describe("when the push is missed or the socket is down", () => {
	it("the poll claims when the hub never connects (HTTP fallback)", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		queuedTurn(edge);
		const hub = fakeHub({ refuse: true });
		start(edge, hub, { pollMs: 1_000 });
		expect(await until(() => edge.deviceQueue.length === 0, 4_000)).toBe(true);
	});

	it("without a hub configured the poll alone claims, as before", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		queuedTurn(edge);
		start(edge, null, { pollMs: 1_000 });
		expect(await until(() => edge.deviceQueue.length === 0, 4_000)).toBe(true);
	});

	it("reconnects after a drop with backoff and claims what was queued meanwhile", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		const hub = fakeHub();
		const runner = start(edge, hub);
		await until(() => runner.hubConnected());
		const first = hub.current() as FakeSocket;
		first.drop(1006);
		expect(await until(() => !runner.hubConnected())).toBe(true);
		queuedTurn(edge);
		expect(await until(() => hub.sockets.length === 2)).toBe(true);
		// The new connection's first act is a claim: the push sent while down is not needed.
		expect(await until(() => edge.deviceQueue.length === 0)).toBe(true);
	});

	it("a pushed-but-unclaimed turn stays queued and a restarted runner claims it", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		const hub = fakeHub();
		const first = start(edge, hub);
		await until(() => first.hubConnected());
		await first.stop();
		queuedTurn(edge);
		expect(edge.deviceQueue).toHaveLength(1);
		start(edge, fakeHub());
		expect(await until(() => edge.deviceQueue.length === 0)).toBe(true);
	});

	it("a revoked computer is refused by the HTTP fallback and the runner says so", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		edge.state.deviceRevoked = true;
		queuedTurn(edge);
		const states: string[] = [];
		start(edge, fakeHub({ refuse: true }), {
			onState: (state) => states.push(state.status),
		});
		expect(await until(() => states.includes("refused"))).toBe(true);
		expect(edge.deviceQueue).toHaveLength(1);
	});

	it("ignores an unknown or malformed frame from the hub", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		const hub = fakeHub();
		const runner = start(edge, hub);
		await until(() => runner.hubConnected());
		const socket = hub.current() as FakeSocket;
		socket.push({ t: "nonsense" } as never);
		socket.push("pong");
		expect(runner.hubConnected()).toBe(true);
	});
});

describe("the HTTP fallback poll", () => {
	it("stays at its base for the first minutes of an outage, then slows to a cap", async () => {
		const { fallbackPollDelayMs } = await import("./device-runner");
		expect(fallbackPollDelayMs(3_000, 0)).toBe(3_000);
		expect(fallbackPollDelayMs(3_000, 5 * 60_000)).toBe(3_000);
		expect(fallbackPollDelayMs(3_000, 10 * 60_000)).toBe(6_000);
		expect(fallbackPollDelayMs(3_000, 20 * 60_000)).toBe(12_000);
		expect(fallbackPollDelayMs(3_000, 90 * 60_000)).toBe(15_000);
		expect(fallbackPollDelayMs(600_000, 0)).toBe(600_000);
	});

	it("are left at the server, where they expire, while no other device is let in", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		const hub = fakeHub();
		const sealing = await generateSealingKey();
		const reads = { on: false };
		let pulls = 0;
		const runner = startDeviceRunner({
			edgeUrl: EDGE,
			identity: edge.deviceIdentity,
			logins: { apiKey: async () => null, saveLogin: async () => undefined },
			allowed: () => false,
			fetch: async (url, init) => {
				if (new URL(String(url)).pathname === DEVICE_INBOX_PATH) {
					pulls++;
					return Response.json({ messages: [] });
				}
				return edge.fetchEdge(url, init);
			},
			now: () => edge.state.now,
			pollMs: 600_000,
			hub: {
				socket: hub.factory,
				backoff: { minMs: 20, maxMs: 100 },
				pingMs: 60_000,
				livenessMs: 120_000,
				publicKey: () => sealing.publicKey,
				reads: {
					handler: {} as never,
					remoteReads: () => reads.on,
					approvals: denyAllApprovals,
				},
				inbox: { keys: () => [sealing], store: async () => undefined },
			},
		});
		stops.push(() => runner.stop());
		expect(await until(() => hub.current() !== undefined)).toBe(true);
		hub.current()?.push({ t: "wake", why: "inbox" });
		await new Promise((r) => setTimeout(r, 80));
		expect(pulls).toBe(0);
		reads.on = true;
		hub.current()?.push({ t: "wake", why: "inbox" });
		expect(await until(() => pulls === 1)).toBe(true);
	});
});
