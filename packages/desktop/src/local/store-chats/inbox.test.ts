import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
	generateSealingKey,
	sealedContext,
	sealToPublicKey,
	toBase64Url,
} from "../../../../../src/domain/sealed-box.ts";
import {
	CHAT,
	DEVICE,
	type HubHarness,
	startHubHarness,
} from "../../../../../src/server/edge/device-hub/test-harness.ts";
import type { HubSocketFactory } from "../../../../../src/server/jobs/device-hub-client.ts";
import { startDeviceRunner } from "../../../../../src/server/jobs/device-runner.ts";
import { storeInboxHook } from "./inbox.ts";
import { ChatStore } from "./store.ts";

/**
 * A sealed message pulled from the server's transit queue (the real DeviceHub
 * under wrangler dev --local, a stand-in database) is stored in the real local
 * store BEFORE it is acknowledged, a restart that redelivers it stores nothing
 * twice, and a store that cannot write leaves the message unacknowledged.
 */
let harness: HubHarness;
let dir: string;
beforeAll(async () => {
	harness = await startHubHarness({ fast: true });
}, 60_000);
afterAll(async () => {
	await harness?.dispose();
});
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const stop of stops.splice(0)) await stop();
	if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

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
	});
const until = async (check: () => boolean, ms = 8_000) => {
	const end = Date.now() + ms;
	while (!check() && Date.now() < end)
		await new Promise((r) => setTimeout(r, 10));
	return check();
};

async function row(
	sealing: { publicKey: string },
	messageId: string,
	text: string,
) {
	return {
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
	};
}

async function startRunner(
	store: ChatStore,
	sealing: Awaited<ReturnType<typeof generateSealingKey>>,
) {
	const runner = startDeviceRunner({
		edgeUrl: harness.url,
		identity: await harness.identity(),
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
			if (url.pathname === "/box/v1/device/claim")
				return new Response(null, { status: 204 });
			if (url.pathname === "/box/v1/device/register")
				return Response.json({ ok: true });
			return fetch(input as never, init);
		}) as typeof fetch,
		hub: {
			socket: wsFactory,
			pingMs: 100,
			livenessMs: 400,
			backoff: { minMs: 20, maxMs: 100 },
			publicKey: () => sealing.publicKey,
			inbox: storeInboxHook(store, () => [sealing]),
		},
	});
	stops.push(() => runner.stop());
	await until(() => runner.hubConnected());
	return runner;
}

describe("the sealed inbox on the real hub", () => {
	it("stores a pulled message in the local store, then acknowledges it; a redelivery stores nothing twice", async () => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-inbox-"));
		const store = ChatStore.open(dir, crypto.randomBytes(32));
		const sealing = await generateSealingKey();
		await startRunner(store, sealing);
		const message = await row(sealing, "message-1", "hello from my phone");
		harness.state.inbox = [message];
		harness.state.acked.length = 0;
		await harness.notify(DEVICE, "inbox");
		expect(await until(() => harness.state.acked.includes(message.id))).toBe(
			true,
		);
		// In the store, as the plaintext the server sealed.
		const held = store.inboxMessages();
		expect(held).toHaveLength(1);
		expect(held[0]).toMatchObject({ chatId: CHAT, messageId: "message-1" });
		expect(new TextDecoder().decode(held[0]?.plaintext)).toBe(
			"hello from my phone",
		);
		expect(harness.state.inbox).toEqual([]);

		// The ack was lost: the server redelivers the same message id (a new row).
		const again = { ...message, id: crypto.randomUUID() };
		harness.state.inbox = [again];
		await harness.notify(DEVICE, "inbox");
		expect(await until(() => harness.state.acked.includes(again.id))).toBe(
			true,
		);
		expect(store.inboxMessages()).toHaveLength(1);
		store.close();
	});

	it("leaves a message unacknowledged when the store cannot write it", async () => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-inbox-"));
		const store = ChatStore.open(dir, crypto.randomBytes(32));
		const sealing = await generateSealingKey();
		await startRunner(store, sealing);
		store.close();
		const message = await row(sealing, "message-2", "x");
		harness.state.inbox = [message];
		harness.state.acked.length = 0;
		await harness.notify(DEVICE, "inbox");
		await new Promise((r) => setTimeout(r, 800));
		expect(harness.state.acked).toEqual([]);
		expect(harness.state.inbox).toHaveLength(1);
	});
});
