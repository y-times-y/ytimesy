import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	argsDigest,
	COMPUTER_LIST_CHAT,
	readLines,
} from "#/domain/device-hub-protocol";
import {
	fromBase64Url,
	generateSealingKey,
	openSealed,
	sealedContext,
} from "#/domain/sealed-box";
import { verifyReadRequest } from "#/domain/turn-box-grant";
import {
	CHAT,
	DEVICE,
	type HubHarness,
	startHubHarness,
	USER,
} from "../edge/device-hub/test-harness";
import { type ComputerDeps, computerOp } from "./local-live-computer";
import { liveRead, resetReadWindows } from "./local-live-read";

/**
 * The web Worker's side of the computer ops (list, send, stop, place) and of
 * a chat read by computer, end to end against the real DeviceHub: only a user
 * on the local-only rollout, only their own online computer with reads on,
 * a send sealed to the computer's key with no row kept for it, and the
 * setting the edge signs into the arguments.
 */
let harness: HubHarness;
beforeAll(async () => {
	harness = await startHubHarness({ fast: true });
}, 60_000);
afterAll(async () => {
	await harness?.dispose();
});

type World = {
	localOnly: boolean;
	device: {
		remoteReads: boolean;
		online: boolean;
		publicKey: string | null;
	} | null;
	starts: boolean | null;
	enqueued: number;
};
let world: World;
beforeEach(() => {
	resetReadWindows();
	world = {
		localOnly: true,
		device: { remoteReads: true, online: true, publicKey: null },
		starts: true,
		enqueued: 0,
	};
});

function deps(): ComputerDeps {
	return {
		enabled: () => true,
		localOnly: () => world.localOnly,
		placement: async () => {
			world.enqueued += 0;
			throw new Error("a computer op never looks a chat up in the database");
		},
		device: async (user, deviceId) =>
			user === USER && deviceId === DEVICE ? world.device : null,
		remoteStarts: async () => world.starts,
		edgeKeys: () => ({ privateKey: harness.keys.privateKey }),
		delivery: () => ({ url: harness.url, secret: harness.secret }),
		fetch: (url, init) => fetch(url, init),
		now: Date.now,
	};
}

/**
 * Reads an answer to its end. The relay answers 200 as soon as the hub takes the
 * request, so cancelling the body at once can abort it before the device has
 * been sent the frame (the test then reads a request that never arrived): the
 * device ends the stream only after it got the frame.
 */
async function drain(response: Response) {
	for await (const _line of readLines(response.body as never)) {
		// Nothing to keep: the device's frames are read from its own record.
	}
}

const viewer = { id: "viewer-session-1", label: "Chrome on Mac" };
const ask = (
	op: string,
	extra: {
		chatId?: string;
		args?: unknown;
		payload?: unknown;
		messageId?: string;
		user?: string;
		deviceId?: string;
	} = {},
) =>
	computerOp(
		{
			userId: extra.user ?? USER,
			deviceId: extra.deviceId ?? DEVICE,
			op,
			...(extra.chatId ? { chatId: extra.chatId } : {}),
			args: extra.args ?? {},
			...(extra.payload !== undefined ? { payload: extra.payload } : {}),
			...(extra.messageId ? { messageId: extra.messageId } : {}),
			viewer,
		},
		deps(),
	);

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

const lastReq = (d: Awaited<ReturnType<typeof serving>>) =>
	d.frames.filter((frame) => frame.t === "req").at(-1) as {
		envelope: string;
		args: Record<string, unknown>;
	};

describe("the computer's list", () => {
	it("relays a list to the computer with a placeholder chat and returns its answer", async () => {
		const d = await serving(({ args }) => [
			`${JSON.stringify({ t: "result", data: { rows: [], args } })}\n`,
		]);
		const response = await ask("list", { args: { limit: 20, query: "fix" } });
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe("application/x-ndjson");
		const lines = [];
		for await (const line of readLines(response.body as never))
			lines.push(line);
		expect(lines[0]).toEqual({
			t: "result",
			data: { rows: [], args: { limit: 20, query: "fix" } },
		});
		const request = lastReq(d);
		const envelope = await verifyReadRequest(
			harness.keys.publicKey,
			request.envelope,
		);
		expect(envelope).toMatchObject({
			userId: USER,
			deviceId: DEVICE,
			op: "list",
			chatId: COMPUTER_LIST_CHAT,
			viewerId: "viewer-session-1",
		});
		expect(envelope?.argsDigest).toBe(await argsDigest(request.args));
		d.close();
	});

	it("never looks a chat up in the database", async () => {
		const d = await serving(() => [`{"t":"result","data":{}}\n`]);
		const response = await ask("list");
		expect(response.status).toBe(200);
		await drain(response);
		d.close();
	});
});

describe("who may ask", () => {
	it("refuses a user who is not on the local-only rollout, before any hub call", async () => {
		world.localOnly = false;
		const response = await ask("list");
		expect(response.status).toBe(404);
		expect(((await response.json()) as Record<string, unknown>).error).toBe(
			"unavailable",
		);
	});

	it("refuses another user's computer, a computer that is off, and one with reads off", async () => {
		expect((await ask("list", { user: "mallory" })).status).toBe(404);
		expect((await ask("list", { deviceId: CHAT })).status).toBe(404);
		world.device = { remoteReads: true, online: false, publicKey: null };
		const off = await ask("list");
		expect(off.status).toBe(404);
		expect(((await off.json()) as Record<string, unknown>).error).toBe(
			"computer-off",
		);
		world.device = { remoteReads: false, online: true, publicKey: null };
		const readsOff = await ask("list");
		expect(readsOff.status).toBe(403);
		expect(((await readsOff.json()) as Record<string, unknown>).error).toBe(
			"reads-off",
		);
	});

	it("refuses an unknown op, and a chat op through the computer door", async () => {
		expect((await ask("delete")).status).toBe(400);
		expect((await ask("page")).status).toBe(400);
		expect((await ask("list", { args: { path: "/etc" } })).status).toBe(400);
	});
});

describe("a send", () => {
	const message = (text: string) => ({
		v: 1,
		text,
		modelId: "local:anthropic:claude-x",
	});

	it("is sealed to the computer's key, relayed live and kept nowhere", async () => {
		const key = await generateSealingKey();
		world.device = {
			remoteReads: true,
			online: true,
			publicKey: key.publicKey,
		};
		const d = await serving(() => [
			`${JSON.stringify({ t: "result", data: { status: "accepted" } })}\n`,
		]);
		const response = await ask("send", {
			chatId: CHAT,
			messageId: "message-0001",
			payload: message("hello there"),
		});
		expect(response.status).toBe(200);
		const lines = [];
		for await (const line of readLines(response.body as never))
			lines.push(line);
		expect(lines[0]).toEqual({ t: "result", data: { status: "accepted" } });
		expect(world.enqueued).toBe(0);
		const request = lastReq(d);
		expect(request.args).toMatchObject({
			messageId: "message-0001",
			starts: true,
		});
		const opened = await openSealed(
			key.private,
			fromBase64Url(request.args.sealed as string),
			sealedContext(DEVICE, CHAT, "message-0001"),
		);
		expect(JSON.parse(new TextDecoder().decode(opened))).toEqual(
			message("hello there"),
		);
		const envelope = await verifyReadRequest(
			harness.keys.publicKey,
			request.envelope,
		);
		expect(envelope).toMatchObject({ op: "send", chatId: CHAT });
		d.close();
	});

	it("signs the person's remote-starts setting itself and ignores one the browser sends", async () => {
		const key = await generateSealingKey();
		world.device = {
			remoteReads: true,
			online: true,
			publicKey: key.publicKey,
		};
		world.starts = false;
		const d = await serving(() => [`{"t":"result","data":{}}\n`]);
		const response = await ask("send", {
			chatId: CHAT,
			messageId: "message-0002",
			payload: message("hi"),
			args: { starts: true },
		});
		await drain(response);
		expect(lastReq(d).args.starts).toBe(false);
		d.close();
	});

	it("does not queue for an off computer: the answer is computer-off and nothing is stored", async () => {
		const key = await generateSealingKey();
		world.device = {
			remoteReads: true,
			online: false,
			publicKey: key.publicKey,
		};
		const response = await ask("send", {
			chatId: CHAT,
			messageId: "message-0003",
			payload: message("hi"),
		});
		expect(response.status).toBe(404);
		expect(((await response.json()) as Record<string, unknown>).error).toBe(
			"computer-off",
		);
		expect(world.enqueued).toBe(0);
	});

	it("needs a key, a valid message id and a text message of a bounded size", async () => {
		const withKey = async () => {
			const key = await generateSealingKey();
			world.device = {
				remoteReads: true,
				online: true,
				publicKey: key.publicKey,
			};
		};
		expect(
			(
				await ask("send", {
					chatId: CHAT,
					messageId: "message-0004",
					payload: message("hi"),
				})
			).status,
		).toBe(409);
		await withKey();
		expect(
			(await ask("send", { chatId: CHAT, payload: message("hi") })).status,
		).toBe(400);
		expect(
			(
				await ask("send", {
					chatId: CHAT,
					messageId: "message-0005",
					payload: { v: 1, text: "" },
				})
			).status,
		).toBe(400);
		expect(
			(
				await ask("send", {
					chatId: CHAT,
					messageId: "message-0006",
					payload: message("x".repeat(100_000 + 1)),
				})
			).status,
		).toBe(400);
		expect(
			(
				await ask("send", {
					messageId: "message-0007",
					payload: message("hi"),
				})
			).status,
		).toBe(400);
	});
});

describe("stop and place", () => {
	it("relays a stop for a chat, and a place with the project and folder id and the signed setting", async () => {
		const d = await serving(() => [`{"t":"result","data":{"ok":true}}\n`]);
		const stop = await ask("stop", { chatId: CHAT });
		expect(stop.status).toBe(200);
		await drain(stop);
		expect(
			await verifyReadRequest(harness.keys.publicKey, lastReq(d).envelope),
		).toMatchObject({ op: "stop", chatId: CHAT });
		const place = await ask("place", {
			args: { newChat: { projectId: "project-1", folderId: "folder-1" } },
		});
		expect(place.status).toBe(200);
		await drain(place);
		expect(lastReq(d).args).toEqual({
			newChat: { projectId: "project-1", folderId: "folder-1" },
			starts: true,
		});
		d.close();
	});

	it("relays a stop of one command, and a change to a waiting message with its new text sealed", async () => {
		world.device = {
			remoteReads: true,
			online: true,
			publicKey: (await generateSealingKey()).publicKey,
		};
		const d = await serving(() => [`{"t":"result","data":{}}\n`]);
		await drain(
			await ask("stop", { chatId: CHAT, args: { itemId: "claude-1" } }),
		);
		expect(lastReq(d).args).toEqual({ itemId: "claude-1" });
		const change = {
			chatId: CHAT,
			messageId: "message-0001",
			args: { act: "send" },
		};
		await drain(await ask("queued", change));
		expect(lastReq(d).args).toEqual({ act: "send", messageId: "message-0001" });
		await drain(
			await ask("queued", {
				...change,
				args: { act: "edit" },
				payload: { v: 1, text: "the new words", modelId: "queued" },
			}),
		);
		const { sealed, ...rest } = lastReq(d).args;
		expect(rest).toEqual({ act: "edit", messageId: "message-0001" });
		expect(typeof sealed).toBe("string");
		expect(JSON.stringify(d.frames)).not.toContain("the new words");
		d.close();
		expect((await ask("queued", { ...change, args: {} })).status).toBe(400);
		expect(
			(await ask("queued", { chatId: CHAT, args: { act: "send" } })).status,
		).toBe(400);
	});

	it("needs a chat for a stop and a project with a folder for a place", async () => {
		expect((await ask("stop")).status).toBe(400);
		expect((await ask("place")).status).toBe(400);
	});
});

describe("a chat read by computer", () => {
	it("reads a chat the database has no record of, from the named computer, for a local-only user", async () => {
		const d = await serving(() => [
			`${JSON.stringify({ t: "result", data: { items: [] } })}\n`,
		]);
		const response = await liveRead(
			{
				userId: USER,
				sessionId: CHAT,
				deviceId: DEVICE,
				op: "page",
				args: {},
				viewer,
			},
			deps(),
		);
		expect(response.status).toBe(200);
		await drain(response);
		expect(
			await verifyReadRequest(harness.keys.publicKey, lastReq(d).envelope),
		).toMatchObject({ op: "page", chatId: CHAT, deviceId: DEVICE });
		d.close();
	});

	it("refuses that for a user who is not local-only, and never serves a computer op as a chat read", async () => {
		world.localOnly = false;
		const off = await liveRead(
			{
				userId: USER,
				sessionId: CHAT,
				deviceId: DEVICE,
				op: "page",
				args: {},
				viewer,
			},
			deps(),
		);
		expect(off.status).toBe(404);
		world.localOnly = true;
		for (const op of ["list", "send", "stop", "place"]) {
			const refused = await liveRead(
				{
					userId: USER,
					sessionId: CHAT,
					deviceId: DEVICE,
					op,
					args: {},
					viewer,
				},
				deps(),
			);
			expect(refused.status).toBe(400);
		}
	});
});
