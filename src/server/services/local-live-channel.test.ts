import { beforeEach, describe, expect, it } from "vitest";
import { argsDigest } from "#/domain/device-hub-protocol";
import {
	fromBase64Url,
	generateSealingKey,
	openSealed,
	type SealingKey,
	sealedContext,
} from "#/domain/sealed-box";
import {
	generateTurnBoxKeyPair,
	verifyReadRequest,
} from "#/domain/turn-box-grant";
import { type ChannelDeps, channelCall } from "./local-live-channel";
import { resetReadWindows } from "./local-live-read";

/**
 * The web Worker's side of the channel: who may ask, the request sealed to
 * the computer's key for exactly this chat and request id, the signed
 * envelope on the channel op, the relay, plain refusals, and where the time
 * went (Server-Timing). The hub and the database are plain functions here
 * (the relay itself is the live read's, tested against the real hub).
 */
const USER = "user-1";
const DEVICE = "11111111-1111-4111-8111-111111111111";
const CHAT = "22222222-2222-4222-8222-222222222222";
const viewer = { id: "viewer-session-1", label: "Chrome on Mac" };

let keys: Awaited<ReturnType<typeof generateTurnBoxKeyPair>>;
let sealing: SealingKey;
let relayed: {
	url: string;
	body: { envelope: string; args: { messageId: string; sealed: string } };
}[];
let world: {
	localOnly: boolean;
	place:
		| { place: "device"; deviceId: string | null }
		| { place: "cloud" }
		| null;
	device: {
		remoteReads: boolean;
		online: boolean;
		publicKey: string | null;
	} | null;
};

beforeEach(async () => {
	resetReadWindows();
	keys ??= await generateTurnBoxKeyPair();
	sealing ??= await generateSealingKey();
	relayed = [];
	world = {
		localOnly: true,
		place: { place: "device", deviceId: DEVICE },
		device: { remoteReads: true, online: true, publicKey: sealing.publicKey },
	};
});

function deps(): ChannelDeps {
	return {
		enabled: () => true,
		localOnly: () => world.localOnly,
		placement: async () => world.place as never,
		device: async () => world.device,
		edgeKeys: () => ({ privateKey: keys.privateKey }),
		delivery: () => ({ url: "https://edge.test", secret: "s".repeat(32) }),
		fetch: async (url, init) => {
			relayed.push({ url, body: JSON.parse(String(init.body)) });
			return new Response(
				`${JSON.stringify({ t: "result", data: { ok: 1 } })}\n${JSON.stringify({ t: "end" })}\n`,
				{
					headers: {
						"content-type": "application/x-ndjson",
						"server-timing": "verify;dur=1, hub;dur=2",
					},
				},
			);
		},
		now: Date.now,
	};
}

const call = (request: unknown, extra: { deviceId?: string } = {}) =>
	channelCall(
		{ userId: USER, chatId: CHAT, request, viewer, ...extra },
		deps(),
	);

describe("the web Worker's channel", () => {
	it("seals the request to the computer's key for this chat and request id, signs the channel op, and relays the answer", async () => {
		const response = await call({ v: 1, call: { m: "files.list" } });
		expect(response.status).toBe(200);
		expect(await response.text()).toContain('"t":"result"');
		expect(relayed).toHaveLength(1);
		const { envelope, args } = relayed[0]?.body ?? ({} as never);
		const signed = await verifyReadRequest(keys.publicKey, envelope);
		expect(signed).toMatchObject({
			userId: USER,
			chatId: CHAT,
			deviceId: DEVICE,
			op: "channel",
			viewerId: viewer.id,
		});
		expect(signed?.argsDigest).toBe(await argsDigest(args));
		// Only the computer can read what was asked; the hub sees none of it.
		expect(JSON.stringify(relayed[0]?.body)).not.toContain("files.list");
		const opened = await openSealed(
			sealing.private,
			fromBase64Url(args.sealed),
			sealedContext(DEVICE, CHAT, args.messageId),
		);
		expect(JSON.parse(new TextDecoder().decode(opened))).toEqual({
			v: 1,
			call: { m: "files.list" },
		});
	});

	it("says where the time went: this server's hops, then the edge's renamed", async () => {
		const response = await call({ v: 1, call: { m: "hello" } });
		const timing = response.headers.get("server-timing") ?? "";
		expect(timing).toMatch(/db;dur=/);
		expect(timing).toMatch(/seal;dur=/);
		expect(timing).toMatch(/edge;dur=/);
		expect(timing).toContain("edge-hub;dur=2");
	});

	it("refuses a request it does not know before anything leaves", async () => {
		const response = await call({ v: 1, call: { m: "shell.exec" } });
		expect(response.status).toBe(400);
		expect(relayed).toEqual([]);
	});

	it("refuses a save too large to seal", async () => {
		const response = await call({
			v: 1,
			call: {
				m: "files.write",
				path: "a.txt",
				text: "é".repeat(150_000),
				base: { overwrite: true },
			},
		});
		expect(response.status).toBe(413);
		expect(relayed).toEqual([]);
	});

	it("fails closed: a computer that is off, has reads off or no key, or a chat not on a computer", async () => {
		world.device = {
			remoteReads: true,
			online: false,
			publicKey: sealing.publicKey,
		};
		expect((await call({ v: 1, call: { m: "hello" } })).status).toBe(404);
		world.device = {
			remoteReads: false,
			online: true,
			publicKey: sealing.publicKey,
		};
		expect((await call({ v: 1, call: { m: "hello" } })).status).toBe(403);
		world.device = { remoteReads: true, online: true, publicKey: null };
		expect((await call({ v: 1, call: { m: "hello" } })).status).toBe(409);
		world.device = {
			remoteReads: true,
			online: true,
			publicKey: sealing.publicKey,
		};
		world.place = { place: "cloud" };
		expect((await call({ v: 1, call: { m: "hello" } })).status).toBe(404);
		expect(relayed).toEqual([]);
	});

	it("keystrokes have their own per-user lane: a person typing never uses up the reads, and reads never hold back typing", async () => {
		for (let i = 0; i < 300; i++) {
			const response = await call({
				v: 1,
				call: { m: "terminal.input", data: "a" },
			});
			expect(response.status, `input ${i}`).toBe(200);
		}
		expect((await call({ v: 1, call: { m: "hello" } })).status).toBe(200);
		const lanes = relayed.map(
			async (sent) =>
				(await verifyReadRequest(keys.publicKey, sent.body.envelope))?.op,
		);
		expect(
			(await Promise.all(lanes)).filter((op) => op === "input"),
		).toHaveLength(300);
		for (let i = 0; i < 239; i++) await call({ v: 1, call: { m: "hello" } });
		expect((await call({ v: 1, call: { m: "hello" } })).status).toBe(429);
		expect(
			(await call({ v: 1, call: { m: "terminal.input", data: "b" } })).status,
		).toBe(200);
	});

	it("a computer named by the page is only for a user on the local-only rollout", async () => {
		world.place = null;
		expect(
			(await call({ v: 1, call: { m: "hello" } }, { deviceId: DEVICE })).status,
		).toBe(200);
		world.localOnly = false;
		expect(
			(await call({ v: 1, call: { m: "hello" } }, { deviceId: DEVICE })).status,
		).toBe(404);
	});
});
