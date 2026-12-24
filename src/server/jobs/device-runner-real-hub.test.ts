import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { readLines } from "#/domain/device-hub-protocol";
import {
	generateSealingKey,
	type SealingKey,
	sealedContext,
	sealToPublicKey,
	toBase64Url,
} from "#/domain/sealed-box";
import {
	CHAT,
	DEVICE,
	type HubHarness,
	startHubHarness,
	USER,
} from "../edge/device-hub/test-harness";
import type { HubSocketFactory } from "./device-hub-client";
import type { LiveReadHandler, ReadApprovals } from "./device-live-reads";
import { startDeviceRunner } from "./device-runner";

/**
 * The real runner against the real DeviceHub (wrangler dev --local): presence,
 * the server's push making the computer claim, a signed live read relayed to
 * the computer and re-checked there, the first-read hold, and a sealed message
 * pulled, stored and acknowledged. The HTTP claim and heartbeat are recorded
 * stand-ins (this file is about the standing connection).
 */
let harness: HubHarness;
beforeAll(async () => {
	harness = await startHubHarness({ fast: true });
}, 60_000);
afterAll(async () => {
	await harness?.dispose();
});

/** The runtime's WebSocket needs the identity as a header: the `ws` package does that in Node. */
const wsFactory: HubSocketFactory = (url, token) =>
	new Promise((resolve, reject) => {
		const socket = new WebSocket(url.replace(/^http/, "ws"), {
			headers: { authorization: `Bearer ${token}` },
		});
		const messages: ((text: string) => void)[] = [];
		const closes: ((code: number) => void)[] = [];
		socket.on("open", () =>
			resolve({
				send: (text) => socket.send(text),
				close: () => socket.close(1000),
				terminate: () => socket.terminate(),
				onMessage: (handler) => messages.push(handler),
				onClose: (handler) => closes.push(handler),
			}),
		);
		socket.on("message", (data) => {
			for (const handler of messages) handler(data.toString());
		});
		socket.on("close", (code) => {
			for (const handler of closes) handler(code);
		});
		socket.on("error", () => reject(new Error("socket failed")));
		socket.on("unexpected-response", () => reject(new Error("refused")));
	});

const until = async (check: () => boolean, ms = 6_000) => {
	const end = Date.now() + ms;
	while (!check() && Date.now() < end)
		await new Promise((r) => setTimeout(r, 10));
	return check();
};

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const stop of stops.splice(0)) await stop();
});

function fakeStore(): LiveReadHandler {
	return {
		has: (chatId) => chatId === CHAT,
		page: async () => ({ items: [{ id: "i1" }], hasOlderItems: false }),
		since: async () => ({ items: [] }),
		subscribe: async () => undefined,
		detail: async () => null,
		blob: async () => null,
		canvas: async () => null,
		files: async () => null,
		titles: async () => ({}),
	};
}

async function start(
	options: {
		approvals?: ReadApprovals;
		remoteReads?: boolean;
		sealing?: SealingKey;
		stored?: {
			rowId: string;
			messageId: string;
			text: string;
			acked: boolean;
		}[];
		storeFails?: boolean;
	} = {},
) {
	const calls: string[] = [];
	const identity = await harness.identity();
	const runner = startDeviceRunner({
		edgeUrl: harness.url,
		identity,
		logins: { apiKey: async () => null, saveLogin: async () => undefined },
		allowed: () => false,
		name: "Test computer",
		pollMs: 600_000,
		registerMs: 600_000,
		fetch: (async (input: string | URL | Request, init?: RequestInit) => {
			const url = new URL(
				typeof input === "string"
					? input
					: input instanceof URL
						? input.href
						: input.url,
			);
			if (url.pathname === "/box/v1/device/claim") {
				calls.push("claim");
				return new Response(null, { status: 204 });
			}
			if (url.pathname === "/box/v1/device/register") {
				calls.push("register");
				return Response.json({ ok: true });
			}
			return fetch(input as never, init);
		}) as typeof fetch,
		hub: {
			socket: wsFactory,
			pingMs: 100,
			livenessMs: 400,
			backoff: { minMs: 20, maxMs: 100 },
			reads: {
				handler: fakeStore(),
				remoteReads: () => options.remoteReads ?? true,
				approvals: options.approvals ?? {
					decide: async () => "allow",
					log: () => undefined,
				},
			},
			...(options.sealing
				? {
						publicKey: () => options.sealing?.publicKey,
						inbox: {
							keys: () => (options.sealing ? [options.sealing] : []),
							store: async (message) => {
								if (options.storeFails) throw new Error("disk full");
								// Like the app's store: a row it holds already is not kept twice.
								if (options.stored?.some((m) => m.rowId === message.rowId))
									return;
								options.stored?.push({
									rowId: message.rowId,
									messageId: message.messageId,
									text: new TextDecoder().decode(message.plaintext),
									acked: harness.state.acked.includes(message.rowId),
								});
							},
						},
					}
				: {}),
		},
	});
	stops.push(() => runner.stop());
	return { runner, calls };
}

describe("the runner on the real hub", () => {
	it("connects, is recorded online with its name and key, and the server's push makes it claim at once", async () => {
		const sealing = await generateSealingKey();
		harness.state.presence.length = 0;
		const t = await start({ sealing });
		expect(await until(() => t.runner.hubConnected())).toBe(true);
		expect(await until(() => harness.state.presence.length >= 1)).toBe(true);
		expect(harness.state.presence.at(-1)).toMatchObject({
			userId: USER,
			deviceId: DEVICE,
			name: "Test computer",
			publicKey: sealing.publicKey,
		});
		// The connect claimed once (a push sent while down is not repeated).
		await until(() => t.calls.includes("claim"));
		const before = t.calls.filter((c) => c === "claim").length;
		const sentAt = Date.now();
		const pushed = await harness.notify(DEVICE, "turn");
		expect(await pushed.json()).toEqual({ delivered: true });
		expect(
			await until(() => t.calls.filter((c) => c === "claim").length > before),
		).toBe(true);
		const latency = Date.now() - sentAt;
		// The poll is ten minutes away: this is the push. (Local, same machine.)
		expect(latency).toBeLessThan(2_000);
		console.log(`push-to-claim latency (local): ${latency} ms`);
		// Presence, pushes and pings cost the database nothing beyond the connect.
		const queries = { ...harness.state.calls };
		for (let index = 0; index < 5; index++)
			await harness.notify(DEVICE, "turn");
		await new Promise((r) => setTimeout(r, 400));
		expect(harness.state.calls).toEqual(queries);
	});

	it("serves a signed live read through the hub, re-checked on the computer", async () => {
		const t = await start();
		await until(() => t.runner.hubConnected());
		await until(() => harness.state.presence.length >= 1);
		const ok = await harness.read({ op: "page", args: { turns: 4 } });
		expect(ok.status).toBe(200);
		const lines = [];
		for await (const line of readLines(ok.body as never)) lines.push(line);
		expect(lines).toEqual([
			{ t: "result", data: { items: [{ id: "i1" }], hasOlderItems: false } },
			{ t: "end", ms: expect.any(Object) },
		]);
		// The edge signed it for another user: the computer refuses.
		const other = await harness.read({ op: "page", userId: "someone-else" });
		const refused = [];
		for await (const line of readLines(other.body as never)) refused.push(line);
		expect(refused).toEqual([{ t: "error", code: "forbidden" }]);
		// A chat this computer does not hold.
		const missing = await harness.read({
			op: "page",
			chatId: "44444444-4444-4444-8444-444444444444",
		});
		const notFound = [];
		for await (const line of readLines(missing.body as never))
			notFound.push(line);
		expect(notFound).toEqual([{ t: "error", code: "not-found" }]);
	});

	it("refuses every read while the computer's remote reads setting is off", async () => {
		const t = await start({ remoteReads: false });
		await until(() => t.runner.hubConnected());
		const response = await harness.read({ op: "page" });
		const lines = [];
		for await (const line of readLines(response.body as never))
			lines.push(line);
		expect(lines).toEqual([{ t: "error", code: "reads-off" }]);
	});

	it("holds the viewer while a person is asked (longer than the first-byte timeout), then serves; a no is denied", async () => {
		let answer: "allow" | "deny" = "allow";
		const t = await start({
			approvals: {
				decide: async (_viewer, hold) => {
					hold(3_000);
					await new Promise((r) => setTimeout(r, 1_100));
					return answer;
				},
				log: () => undefined,
			},
		});
		await until(() => t.runner.hubConnected());
		const slow = await harness.read({ op: "page" });
		const served = [];
		for await (const line of readLines(slow.body as never)) served.push(line);
		expect(served.at(-1)).toEqual({ t: "end", ms: expect.any(Object) });
		answer = "deny";
		const denied = await harness.read({ op: "page" });
		const lines = [];
		for await (const line of readLines(denied.body as never)) lines.push(line);
		expect(lines).toEqual([{ t: "error", code: "denied" }]);
	});

	it("pulls a sealed message when pushed, stores it before the ack, keeps one copy, and does not ack an unstored one", async () => {
		const sealing = await generateSealingKey();
		// What is promised: stored before the ack, one copy kept. The server may
		// hand a message over again until it hears the ack.
		const stored: {
			rowId: string;
			messageId: string;
			text: string;
			acked: boolean;
		}[] = [];
		const t = await start({ sealing, stored });
		await until(() => t.runner.hubConnected());
		const row = async (messageId: string, text: string) => ({
			id: crypto.randomUUID(),
			chatId: CHAT,
			messageId,
			sealed: toBase64Url(
				await sealToPublicKey(
					sealing.publicKey,
					new TextEncoder().encode(text),
					sealedContext(DEVICE, CHAT, messageId),
				),
			),
			recipientKey: sealing.publicKey,
			createdAt: new Date().toISOString(),
		});
		const good = await row("message-1", "hello from my phone");
		// A row sealed to a key this computer does not hold stays (and expires).
		const foreign = {
			...(await row("message-2", "x")),
			recipientKey: "A".repeat(43),
		};
		harness.state.inbox = [good, foreign];
		harness.state.acked.length = 0;
		await harness.notify(DEVICE, "inbox");
		expect(await until(() => harness.state.acked.includes(good.id))).toBe(true);
		expect(stored).toEqual([
			{
				rowId: good.id,
				messageId: "message-1",
				text: "hello from my phone",
				acked: false,
			},
		]);
		expect(harness.state.acked).not.toContain(foreign.id);
		expect(harness.state.inbox.map((r) => r.id)).toEqual([foreign.id]);
	});

	it("does not ack a message it could not store (a full disk), so the server keeps it until it expires", async () => {
		const sealing = await generateSealingKey();
		const t = await start({ sealing, storeFails: true });
		await until(() => t.runner.hubConnected());
		const id = crypto.randomUUID();
		harness.state.inbox = [
			{
				id,
				chatId: CHAT,
				messageId: "message-3",
				sealed: toBase64Url(
					await sealToPublicKey(
						sealing.publicKey,
						new TextEncoder().encode("x"),
						sealedContext(DEVICE, CHAT, "message-3"),
					),
				),
				createdAt: new Date().toISOString(),
				...({ recipientKey: sealing.publicKey } as object),
			} as never,
		];
		harness.state.acked.length = 0;
		await harness.notify(DEVICE, "inbox");
		await new Promise((r) => setTimeout(r, 800));
		expect(harness.state.acked).toEqual([]);
		expect(harness.state.inbox).toHaveLength(1);
	});

	it("reconnects after the connection is lost and is recorded again", async () => {
		const t = await start();
		await until(() => t.runner.hubConnected());
		const hub = t.runner.hub;
		expect(hub).toBeTruthy();
		const connectsBefore = hub?.connects ?? 0;
		hub?.drop();
		expect(await until(() => (hub?.connects ?? 0) > connectsBefore)).toBe(true);
		expect(await until(() => t.runner.hubConnected())).toBe(true);
		const response = await harness.read({ op: "page" });
		const lines = [];
		for await (const line of readLines(response.body as never))
			lines.push(line);
		expect(lines.at(-1)).toEqual({ t: "end", ms: expect.any(Object) });
	});
});
