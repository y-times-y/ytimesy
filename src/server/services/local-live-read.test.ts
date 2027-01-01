import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readLines } from "#/domain/device-hub-protocol";
import {
	generateSealingKey,
	openSealed,
	sealedContext,
} from "#/domain/sealed-box";
import { viewerLabel } from "#/domain/viewer-label";
import {
	CHAT,
	DEVICE,
	type HubHarness,
	startHubHarness,
	USER,
} from "../edge/device-hub/test-harness";
import {
	handleLocalLiveRead,
	LIVE_COMPUTER_PATH,
	LIVE_READ_PATH,
	LIVE_SEND_PATH,
	type LocalLiveHandlerDeps,
} from "../sockets/local-live-read";
import {
	type LiveReadDeps,
	liveRead,
	resetReadWindows,
	type SendDeps,
	sendToLocalChat,
} from "./local-live-read";

/**
 * The web Worker's side of a live read, end to end against the real DeviceHub
 * (wrangler dev --local): the placement and setting checks, the signed
 * envelope, the relay to a fake computer, and the plain refusals. The
 * database is replaced by plain functions.
 */
let harness: HubHarness;
beforeAll(async () => {
	harness = await startHubHarness({ fast: true });
}, 60_000);
afterAll(async () => {
	await harness?.dispose();
});

type World = {
	enabled: boolean;
	place: "device" | "cloud" | null;
	deviceId: string | null;
	device: {
		remoteReads: boolean;
		online: boolean;
		publicKey: string | null;
	} | null;
	otherChats: Record<
		string,
		{ place: "device" | "cloud"; deviceId: string | null }
	>;
};
let world: World;
beforeEach(() => {
	resetReadWindows();
	world = {
		enabled: true,
		place: "device",
		deviceId: DEVICE,
		device: { remoteReads: true, online: true, publicKey: null },
		otherChats: {},
	};
});

function deps(): LiveReadDeps {
	return {
		enabled: () => world.enabled,
		placement: async (_user, chatId) => {
			if (chatId !== CHAT)
				return world.otherChats[chatId]
					? ({ ...world.otherChats[chatId], folder: "/x" } as never)
					: null;
			if (!world.place) return null;
			return world.place === "device"
				? ({ place: "device", deviceId: world.deviceId, folder: "/x" } as never)
				: ({ place: "cloud" } as never);
		},
		device: async () => world.device,
		edgeKeys: () => ({ privateKey: harness.keys.privateKey }),
		delivery: () => ({ url: harness.url, secret: harness.secret }),
		fetch: (url, init) => fetch(url, init),
		now: Date.now,
	};
}

const viewer = { id: "viewer-session-1", label: "Safari on iPhone" };
const read = (op = "page", args: unknown = {}, user = USER) =>
	liveRead({ userId: user, sessionId: CHAT, op, args, viewer }, deps());

async function serving(
	answer: (frame: { reqId: string; args: unknown }) => string[],
) {
	const d = await harness.connectDevice();
	d.hello();
	d.socket.on("message", (data) => {
		const text = data.toString();
		if (text === "pong") return;
		const frame = JSON.parse(text);
		if (frame.t !== "req") return;
		for (const piece of answer(frame))
			d.send({ t: "chunk", reqId: frame.reqId, data: piece });
		d.send({ t: "end", reqId: frame.reqId });
	});
	await d.waitFor(() => harness.state.presence.length > 0);
	return d;
}

describe("the web Worker's live read", () => {
	it("relays a signed read to the computer and streams its answer, and the computer sees who is asking", async () => {
		const d = await serving(({ args }) => [
			`${JSON.stringify({ t: "result", data: { args } })}\n`,
		]);
		const response = await read("page", { turns: 4 });
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe("application/x-ndjson");
		const lines = [];
		for await (const line of readLines(response.body as never))
			lines.push(line);
		expect(lines).toEqual([
			{ t: "result", data: { args: { turns: 4 } } },
			{ t: "end", ms: expect.any(Object) },
		]);
		const req = d.frames.find((frame) => frame.t === "req") as {
			envelope: string;
		};
		const { verifyReadRequest } = await import("#/domain/turn-box-grant");
		const envelope = await verifyReadRequest(
			harness.keys.publicKey,
			req.envelope,
		);
		expect(envelope).toMatchObject({
			userId: USER,
			chatId: CHAT,
			deviceId: DEVICE,
			op: "page",
			viewerId: "viewer-session-1",
			viewerLabel: "Safari on iPhone",
		});
		d.close();
	});

	it("times its own hops and passes the edge's on, before the stream starts", async () => {
		const d = await serving(() => [
			`${JSON.stringify({ t: "result", data: {} })}\n`,
		]);
		const { createServerTiming } = await import("#/domain/server-timing");
		const timing = createServerTiming();
		const response = await liveRead(
			{ userId: USER, sessionId: CHAT, op: "page", args: {}, viewer, timing },
			deps(),
		);
		expect(response.status).toBe(200);
		expect(timing.header()).toMatch(
			/db;dur=[\d.]+, sign;dur=[\d.]+, edge;dur=/,
		);
		expect(response.headers.get("server-timing")).toMatch(
			/(^|, )verify;dur=[\d.]+, hub;dur=[\d.]+$/,
		);
		await response.text();
		d.close();
	});

	it("answers a plain 404 when the computer is off, from the setting before any hub call", async () => {
		world.device = { remoteReads: true, online: false, publicKey: null };
		const response = await read();
		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({
			error: "computer-off",
			message: "Your computer is off. Turn it on to read this chat.",
		});
	});

	it("answers 404 computer-off when the database says online but the hub holds no socket (the stale case)", async () => {
		const response = await read();
		expect(response.status).toBe(404);
		expect((await response.json()).error).toBe("computer-off");
	});

	it("refuses when the computer's remote reads setting is off, with the flag off, for a cloud chat, and for another user's chat", async () => {
		world.device = { remoteReads: false, online: true, publicKey: null };
		expect((await read()).status).toBe(403);
		world.device = { remoteReads: true, online: true, publicKey: null };
		world.enabled = false;
		expect((await read()).status).toBe(404);
		world.enabled = true;
		world.place = "cloud";
		const cloud = await read();
		expect(cloud.status).toBe(404);
		expect((await cloud.json()).error).toBe("not-local");
		world.place = null;
		expect((await read("page", {}, "mallory")).status).toBe(404);
		world.place = "device";
		world.device = null;
		expect((await read()).status).toBe(404);
	});

	it("refuses an unknown op and arguments it does not know", async () => {
		expect((await read("delete")).status).toBe(400);
		expect((await read("page", { path: "../../etc", x: 1 })).status).toBe(400);
	});

	it("a titles read may name only chats of this user on this computer", async () => {
		const d = await serving(() => [`{"t":"result","data":{}}\n`]);
		const other = "99999999-9999-4999-8999-999999999999";
		world.otherChats[other] = {
			place: "device",
			deviceId: "33333333-3333-4333-8333-333333333333",
		};
		const refused = await read("titles", { chatIds: [CHAT, other] });
		expect(refused.status).toBe(404);
		world.otherChats[other] = { place: "device", deviceId: DEVICE };
		const ok = await read("titles", { chatIds: [CHAT, other] });
		expect(ok.status).toBe(200);
		await ok.body?.cancel();
		d.close();
	});

	it("limits reads per user per minute", async () => {
		const d = await serving(() => [`{"t":"result","data":1}\n`]);
		let limited = 0;
		for (let index = 0; index < 250; index++) {
			const response = await read();
			if (response.status === 429) limited++;
			await response.body?.cancel().catch(() => undefined);
			// The hub's own concurrency and rate rules also apply; only count the user's.
			if (limited > 0) break;
		}
		expect(limited).toBeGreaterThan(0);
		d.close();
	}, 60_000);
});

describe("sealed sends", () => {
	const queued: Parameters<SendDeps["enqueue"]>[0][] = [];
	const pushed: string[] = [];
	let starts = true;
	let existing = false;
	let full = false;
	const sendDeps = (): SendDeps => ({
		...deps(),
		remoteStarts: async () => starts,
		existingChat: async () => existing,
		enqueue: async (input) => {
			if (full) return "full";
			queued.push(input);
			return "queued";
		},
		push: async (deviceId, why) => {
			pushed.push(`${deviceId}:${why}`);
			return true;
		},
	});
	const message = (text: string) => ({
		v: 1,
		text,
		modelId: "local:anthropic:claude-x",
	});
	const send = (payload: unknown = message("hello"), id = "message-0001") =>
		sendToLocalChat(
			{ userId: USER, sessionId: CHAT, messageId: id, payload },
			sendDeps(),
		);
	beforeEach(() => {
		queued.length = 0;
		pushed.length = 0;
		starts = true;
		existing = false;
		full = false;
	});

	it("needs a computer that published a key and allows starts, and takes only a message", async () => {
		world.device = { remoteReads: true, online: true, publicKey: null };
		const noKey = await send();
		expect(noKey.status).toBe(409);
		expect((await noKey.json()).error).toBe("no-key");
		const key = await generateSealingKey();
		world.device = {
			remoteReads: true,
			online: true,
			publicKey: key.publicKey,
		};
		starts = false;
		const refused = await send();
		expect(refused.status).toBe(403);
		expect((await refused.json()).message).toBe(
			"New chats from other devices are off on this computer.",
		);
		// Off, but the chat already lives on this computer: a follow-up passes.
		existing = true;
		expect((await send()).status).toBe(202);
		expect(queued.length).toBe(1);
		queued.length = 0;
		existing = false;
		starts = true;
		expect((await send(message("x".repeat(300_000)))).status).toBe(400);
		expect((await send({ x: 1 })).status).toBe(400);
		expect((await send({ text: "no route" })).status).toBe(400);
		expect((await send(message("a"), "x")).status).toBe(400);
		full = true;
		expect((await send()).status).toBe(429);
		expect(queued).toEqual([]);
	});

	it("queues nothing for a computer that lets no other device see its chats, online or off", async () => {
		const key = await generateSealingKey();
		existing = true;
		for (const online of [true, false]) {
			world.device = { remoteReads: false, online, publicKey: key.publicKey };
			const refused = await send();
			expect(refused.status).toBe(403);
			expect(await refused.json()).toMatchObject({ error: "reads-off" });
		}
		expect(queued).toEqual([]);
		expect(pushed).toEqual([]);
	});

	it("seals to the computer's key, queues it, pushes the computer, and the computer alone opens it", async () => {
		const key = await generateSealingKey();
		world.device = {
			remoteReads: true,
			online: true,
			publicKey: key.publicKey,
		};
		const response = await send(message("from my phone"));
		expect(response.status).toBe(202);
		expect(await response.json()).toEqual({ status: "queued" });
		expect(pushed).toEqual([`${DEVICE}:inbox`]);
		const row = queued[0];
		expect(row).toMatchObject({
			userId: USER,
			deviceId: DEVICE,
			chatId: CHAT,
			messageId: "message-0001",
			recipientKey: key.publicKey,
		});
		expect(Buffer.from(row?.sealed ?? []).toString("latin1")).not.toContain(
			"phone",
		);
		const opened = await openSealed(
			key.private,
			row?.sealed ?? new Uint8Array(),
			sealedContext(DEVICE, CHAT, "message-0001"),
		);
		expect(JSON.parse(new TextDecoder().decode(opened))).toEqual(
			message("from my phone"),
		);
		const other = await generateSealingKey();
		await expect(
			openSealed(
				other.private,
				row?.sealed ?? new Uint8Array(),
				sealedContext(DEVICE, CHAT, "message-0001"),
			),
		).rejects.toThrow();
	});
});

describe("a computer that is off", () => {
	it("takes the message into the sealed queue to wait, says so, and pushes nobody", async () => {
		const queued: Parameters<SendDeps["enqueue"]>[0][] = [];
		const pushed: string[] = [];
		const key = await generateSealingKey();
		world.device = {
			remoteReads: true,
			online: false,
			publicKey: key.publicKey,
		};
		const response = await sendToLocalChat(
			{
				userId: USER,
				sessionId: CHAT,
				messageId: "message-0002",
				payload: { v: 1, text: "wait for me", modelId: "local:anthropic:x" },
			},
			{
				...deps(),
				remoteStarts: async () => true,
				existingChat: async () => true,
				enqueue: async (input) => {
					queued.push(input);
					return "queued";
				},
				push: async (deviceId) => {
					pushed.push(deviceId);
					return true;
				},
			},
		);
		expect(response.status).toBe(202);
		expect(await response.json()).toEqual({ status: "queued", offline: true });
		expect(queued.length).toBe(1);
		expect(pushed).toEqual([]);
	});
	it("still refuses when the computer does not take other devices' messages", async () => {
		const key = await generateSealingKey();
		world.device = {
			remoteReads: true,
			online: false,
			publicKey: key.publicKey,
		};
		const response = await sendToLocalChat(
			{
				userId: USER,
				sessionId: CHAT,
				messageId: "message-0003",
				payload: { v: 1, text: "x", modelId: "local:anthropic:x" },
			},
			{
				...deps(),
				remoteStarts: async () => false,
				existingChat: async () => false,
				enqueue: async () => "queued",
				push: async () => true,
			},
		);
		expect(response.status).toBe(403);
	});
	it("with the setting off, asks only about this chat on this computer, and a send queues nothing for a refused one", async () => {
		const key = await generateSealingKey();
		world.device = {
			remoteReads: true,
			online: true,
			publicKey: key.publicKey,
		};
		const asked: string[] = [];
		const response = await sendToLocalChat(
			{
				userId: USER,
				sessionId: CHAT,
				messageId: "message-0004",
				payload: { v: 1, text: "fork", modelId: "local:anthropic:x" },
			},
			{
				...deps(),
				remoteStarts: async () => false,
				enqueue: async () => "queued",
				push: async () => true,
				existingChat: async (user, chat, device) => {
					asked.push(`${user}:${chat}:${device}`);
					return false;
				},
			},
		);
		expect(response.status).toBe(403);
		expect(asked).toEqual([`${USER}:${CHAT}:${DEVICE}`]);
	});
	it("refuses another user's chat and a revoked computer before the setting matters", async () => {
		const open = {
			...deps(),
			remoteStarts: async () => false,
			existingChat: async () => true,
			enqueue: async () => "queued" as const,
			push: async () => true,
		};
		const go = () =>
			sendToLocalChat(
				{
					userId: USER,
					sessionId: CHAT,
					messageId: "message-0005",
					payload: { v: 1, text: "x", modelId: "local:anthropic:x" },
				},
				open,
			);
		world.device = null;
		expect((await go()).status).toBe(404);
		world.device = { remoteReads: true, online: true, publicKey: null };
		world.place = null;
		expect((await go()).status).toBe(404);
	});
});

describe("the endpoint", () => {
	const handlerDeps = (
		over: Partial<LocalLiveHandlerDeps> = {},
	): LocalLiveHandlerDeps => ({
		trustedOrigins: () => ["https://app.test"],
		session: async () => ({ userId: USER, sessionId: "session-token-1" }),
		read: async (input) => {
			seen.push(input);
			return Response.json({ ok: true });
		},
		send: async () => Response.json({ sent: true }, { status: 202 }),
		computer: async () => Response.json({ computer: true }),
		...over,
	});
	const seen: Parameters<LocalLiveHandlerDeps["read"]>[0][] = [];
	const post = (
		body: unknown,
		headers: Record<string, string> = {},
		path = LIVE_READ_PATH,
	) =>
		new Request(`https://app.test${path}`, {
			method: "POST",
			headers: {
				origin: "https://app.test",
				"user-agent":
					"Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
				...headers,
			},
			body: JSON.stringify(body),
		});

	it("ignores other paths, refuses GET, a foreign origin, a missing session and a bad body", async () => {
		expect(
			await handleLocalLiveRead(
				new Request("https://app.test/x"),
				handlerDeps(),
			),
		).toBeNull();
		expect(
			(
				await handleLocalLiveRead(
					new Request(`https://app.test${LIVE_READ_PATH}`),
					handlerDeps(),
				)
			)?.status,
		).toBe(405);
		expect(
			(
				await handleLocalLiveRead(
					post(
						{ sessionId: CHAT, op: "page" },
						{ origin: "https://evil.test" },
					),
					handlerDeps(),
				)
			)?.status,
		).toBe(403);
		expect(
			(
				await handleLocalLiveRead(
					post({ sessionId: CHAT, op: "page" }, { origin: "" }),
					handlerDeps(),
				)
			)?.status,
		).toBe(403);
		expect(
			(
				await handleLocalLiveRead(
					post({ sessionId: CHAT, op: "page" }),
					handlerDeps({ session: async () => null }),
				)
			)?.status,
		).toBe(401);
		expect(
			(
				await handleLocalLiveRead(
					post({ sessionId: "nope", op: "page" }),
					handlerDeps(),
				)
			)?.status,
		).toBe(400);
	});

	it("passes the signed-in user, a hash of the session as the viewer id and a label, never the session token", async () => {
		seen.length = 0;
		const response = await handleLocalLiveRead(
			post({ sessionId: CHAT, op: "since", args: { rev: 2 } }),
			handlerDeps(),
		);
		expect(response?.status).toBe(200);
		expect(seen[0]).toMatchObject({
			userId: USER,
			sessionId: CHAT,
			op: "since",
			args: { rev: 2 },
			viewer: { label: "Safari on iPhone" },
		});
		expect(seen[0]?.viewer.id).toMatch(/^[0-9a-f]{32}$/);
		expect(JSON.stringify(seen[0])).not.toContain("session-token-1");
		const sent = await handleLocalLiveRead(
			post(
				{ sessionId: CHAT, messageId: "message-0001", payload: { text: "hi" } },
				{},
				LIVE_SEND_PATH,
			),
			handlerDeps(),
		);
		expect(sent?.status).toBe(202);
	});

	it("tells the browser where the time went (Server-Timing), the edge's own hops renamed, and nothing else", async () => {
		const response = await handleLocalLiveRead(
			post({ sessionId: CHAT, op: "page" }),
			handlerDeps({
				read: async (input) => {
					input.timing?.add("db", 4);
					return new Response("{}", {
						headers: { "server-timing": "verify;dur=1, hub;dur=2" },
					});
				},
			}),
		);
		const header = response?.headers.get("server-timing") ?? "";
		expect(header).toMatch(
			/^auth;dur=[\d.]+, db;dur=4, edge-verify;dur=1, edge-hub;dur=2$/,
		);
		const computer = await handleLocalLiveRead(
			post({ deviceId: DEVICE, op: "list" }, {}, LIVE_COMPUTER_PATH),
			handlerDeps(),
		);
		expect(computer?.headers.get("server-timing")).toMatch(/^auth;dur=/);
	});

	it("labels browsers", () => {
		expect(
			viewerLabel(
				"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17 Safari/605.1.15",
			),
		).toBe("Safari on Mac");
		expect(
			viewerLabel(
				"Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537.36 Edg/130.0",
			),
		).toBe("Edge on Windows");
		expect(viewerLabel(null)).toBe("A browser");
	});
});
