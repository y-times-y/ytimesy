import { describe, expect, it } from "vitest";
import {
	argsDigest,
	type DeviceToHub,
	HUB_FRAME_BYTES,
	type HubToDevice,
} from "#/domain/device-hub-protocol";
import {
	generateTurnBoxKeyPair,
	issueReadRequest,
} from "#/domain/turn-box-grant";
import {
	type LiveReadHandler,
	LiveReadService,
	type ReadApprovals,
	type ReadLogEntry,
} from "./device-live-reads";

/**
 * The computer's re-check of a live read, with a fake store handler and a fake
 * approval: nothing here depends on a hub or a database.
 */
const DEVICE = "11111111-1111-4111-8111-111111111111";
const CHAT = "22222222-2222-4222-8222-222222222222";
const ACCOUNT = "user-1";

type Req = Extract<HubToDevice, { t: "req" }>;

function fakeStore(overrides: Partial<LiveReadHandler> = {}): LiveReadHandler {
	return {
		has: (chatId) => chatId === CHAT,
		page: async () => ({
			items: [{ id: "i1", kind: "user" }],
			hasOlderItems: false,
		}),
		since: async (_chat, rev) => ({ items: [], itemsRev: rev }),
		subscribe: async (_chat, _rev, emit, signal) => {
			await emit({ n: 1 });
			await new Promise<void>((resolve) =>
				signal.addEventListener("abort", () => resolve(), { once: true }),
			);
		},
		detail: async (_chat, id) => (id === "i1" ? { id, text: "hello" } : null),
		blob: async (_chat, hash) =>
			hash === "a".repeat(32) ? new Uint8Array(250_000).fill(7) : null,
		canvas: async () => ({ html: "<p>x</p>" }),
		files: async () => ({ paths: ["a.ts"] }),
		titles: async (ids) => Object.fromEntries(ids.map((id) => [id, "A title"])),
		...overrides,
	};
}

async function setup(
	options: {
		handler?: LiveReadHandler;
		remoteReads?: boolean | (() => boolean);
		decide?: ReadApprovals["decide"];
		now?: () => number;
		creditWaitMs?: number;
		subscribePingMs?: number;
		subscribeMaxMs?: number;
	} = {},
) {
	const keys = await generateTurnBoxKeyPair();
	const log: ReadLogEntry[] = [];
	const approvals: ReadApprovals = {
		decide: options.decide ?? (async () => "allow"),
		log: (entry) => log.push(entry),
	};
	const service = new LiveReadService({
		deviceId: DEVICE,
		account: ACCOUNT,
		edgeKey: async () => keys.publicKey,
		handler: options.handler ?? fakeStore(),
		remoteReads:
			typeof options.remoteReads === "function"
				? options.remoteReads
				: () => options.remoteReads !== false,
		approvals,
		...(options.now ? { now: options.now } : {}),
		...(options.creditWaitMs ? { creditWaitMs: options.creditWaitMs } : {}),
		...(options.subscribePingMs
			? { subscribePingMs: options.subscribePingMs }
			: {}),
		...(options.subscribeMaxMs
			? { subscribeMaxMs: options.subscribeMaxMs }
			: {}),
	});
	let counter = 0;
	async function request(
		input: {
			op?: string;
			args?: Record<string, unknown>;
			userId?: string;
			deviceId?: string;
			chatId?: string;
			signedArgs?: Record<string, unknown>;
			expiresAt?: number;
			envelope?: string;
			window?: number;
		} = {},
	): Promise<Req> {
		const args = input.args ?? {};
		counter++;
		return {
			t: "req",
			reqId: `req-${counter}-padding`,
			envelope:
				input.envelope ??
				(await issueReadRequest(
					keys.privateKey,
					{
						userId: input.userId ?? ACCOUNT,
						chatId: input.chatId ?? CHAT,
						deviceId: input.deviceId ?? DEVICE,
						op: input.op ?? "page",
						argsDigest: await argsDigest(input.signedArgs ?? args),
						viewerId: "viewer-session-1",
						viewerLabel: "Safari on iPhone",
						...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
					},
					Date.now(),
				)),
			args: args as never,
			window: input.window ?? 4,
		};
	}
	/** Runs a request; every data frame is credited at once unless `credit` is false. */
	async function run(frame: Req, credit = true) {
		const out: DeviceToHub[] = [];
		await service.handle(frame, (sent) => {
			out.push(sent);
			if (credit && sent.t === "chunk") service.credit(frame.reqId, 1);
		});
		const text = out
			.filter((f): f is Extract<DeviceToHub, { t: "chunk" }> => f.t === "chunk")
			.map((f) => f.data)
			.join("");
		return {
			out,
			lines: text
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line) as { t: string; data?: unknown }),
			terminal: out.at(-1),
		};
	}
	return { service, keys, log, request, run };
}

describe("a read the computer serves", () => {
	it("answers each op from the handler and ends with an end frame", async () => {
		const t = await setup();
		for (const [op, args] of [
			["page", { turns: 4 }],
			["since", { rev: 3 }],
			["detail", { itemId: "i1" }],
			["canvas", {}],
			["files", {}],
			["titles", { chatIds: [CHAT] }],
		] as const) {
			const result = await t.run(await t.request({ op, args }));
			expect(result.lines[0]?.t).toBe("result");
			expect(result.terminal?.t).toBe("end");
		}
		expect(t.log.map((entry) => entry.outcome)).toEqual(
			Array(6).fill("served"),
		);
		expect(t.log[0]).toMatchObject({
			viewerLabel: "Safari on iPhone",
			op: "page",
			chatId: CHAT,
		});
	});

	it("answers a chat's helpers when the handler has them, and says unsupported when it has not (an older app)", async () => {
		const helpers = { helpers: [{ id: "h1" }], pages: {} };
		const withHelpers = await setup({
			handler: { ...fakeStore(), helpers: async () => helpers },
		});
		const served = await withHelpers.run(
			await withHelpers.request({ op: "helpers", args: {} }),
		);
		expect(served.lines[0]).toEqual({ t: "result", data: helpers });
		const older = await setup();
		const refused = await older.run(
			await older.request({ op: "helpers", args: {} }),
		);
		expect(refused.terminal).toMatchObject({ t: "err", code: "unsupported" });
	});

	it("streams a blob in pieces that put back the bytes", async () => {
		const t = await setup();
		const result = await t.run(
			await t.request({ op: "blob", args: { hash: "a".repeat(32) } }),
		);
		const pieces = result.lines.filter((l) => l.t === "blob") as unknown as {
			b64: string;
			last?: boolean;
		}[];
		expect(pieces.length).toBeGreaterThan(1);
		expect(pieces.at(-1)?.last).toBe(true);
		const bytes = Buffer.concat(
			pieces.map((p) => Buffer.from(p.b64, "base64")),
		);
		expect(bytes.length).toBe(250_000);
		expect(bytes.every((byte) => byte === 7)).toBe(true);
	});

	it("never sends a frame over 256 KB and never more than the credit window without credit", async () => {
		const huge = { text: "é".repeat(600_000) };
		const t = await setup({ handler: fakeStore({ page: async () => huge }) });
		const frame = await t.request({ op: "page" });
		const out: DeviceToHub[] = [];
		const finished = t.service.handle(frame, (sent) => out.push(sent));
		await new Promise((resolve) => setTimeout(resolve, 100));
		// Nothing is credited: exactly the window (4) went out, then it waits.
		expect(out.filter((f) => f.t === "chunk")).toHaveLength(4);
		for (const sent of out)
			if (sent.t === "chunk")
				expect(new TextEncoder().encode(sent.data).length).toBeLessThanOrEqual(
					HUB_FRAME_BYTES,
				);
		for (let i = 0; i < 20; i++) t.service.credit(frame.reqId, 1);
		await finished;
		expect(out.at(-1)?.t).toBe("end");
		const text = out
			.filter((f): f is Extract<DeviceToHub, { t: "chunk" }> => f.t === "chunk")
			.map((f) => f.data)
			.join("");
		expect(JSON.parse(text.trim())).toEqual({ t: "result", data: huge });
	});

	it("a slow viewer (no credit for too long) ends the stream with slow-viewer", async () => {
		const t = await setup({
			creditWaitMs: 200,
			handler: fakeStore({
				page: async () => ({ text: "x".repeat(2_000_000) }),
			}),
		});
		const frame = await t.request({ op: "page" });
		const out: DeviceToHub[] = [];
		await t.service.handle(frame, (sent) => out.push(sent));
		expect(out.at(-1)).toEqual({
			t: "err",
			reqId: frame.reqId,
			code: "slow-viewer",
		});
	});

	it("a subscription ends, with nothing more told, once the person lets no other device in", async () => {
		const reads = { on: true };
		const told: string[] = [];
		const t = await setup({
			remoteReads: () => reads.on,
			subscribePingMs: 20,
			handler: fakeStore({
				subscribe: async (_chat, _rev, emit, signal) => {
					await emit({ rev: 1, text: "before" });
					reads.on = false;
					told.push("off");
					await emit({ rev: 2, text: "after" });
					if (!signal.aborted)
						await new Promise((resolve) =>
							signal.addEventListener("abort", resolve, { once: true }),
						);
				},
			}),
		});
		const result = await t.run(
			await t.request({ op: "subscribe", args: { rev: 0 } }),
		);
		expect(told).toEqual(["off"]);
		expect(JSON.stringify(result.lines)).toContain("before");
		expect(JSON.stringify(result.lines)).not.toContain("after");
		expect(result.terminal).toMatchObject({ t: "err", code: "reads-off" });
	});

	it("subscribe streams deltas, pings to stay alive, and stops on cancel", async () => {
		const t = await setup({ subscribePingMs: 40 });
		const frame = await t.request({ op: "subscribe", args: { rev: 0 } });
		const out: DeviceToHub[] = [];
		const finished = t.service.handle(frame, (sent) => {
			out.push(sent);
			if (sent.t === "chunk") t.service.credit(frame.reqId, 1);
		});
		await new Promise((resolve) => setTimeout(resolve, 150));
		const text = out
			.filter((f): f is Extract<DeviceToHub, { t: "chunk" }> => f.t === "chunk")
			.map((f) => f.data)
			.join("");
		expect(text).toContain('{"t":"delta","data":{"n":1}}');
		expect(text).toContain('{"t":"ping"}');
		t.service.cancel(frame.reqId);
		await finished;
		// The hub already forgot the request: no end or error frame is sent.
		expect(out.some((f) => f.t === "end" || f.t === "err")).toBe(false);
	});

	it("a subscription that reaches its own time limit ends cleanly (the viewer subscribes again)", async () => {
		const t = await setup({ subscribeMaxMs: 80 });
		const result = await t.run(
			await t.request({ op: "subscribe", args: { rev: 0 } }),
		);
		expect(result.terminal?.t).toBe("end");
	});
});

describe("what the computer refuses", () => {
	const errorCode = (out: DeviceToHub[]) =>
		(out.find((f) => f.t === "err") as { code: string } | undefined)?.code;

	it("another user's request (a valid envelope for a different account)", async () => {
		const t = await setup();
		const result = await t.run(await t.request({ userId: "someone-else" }));
		expect(errorCode(result.out)).toBe("forbidden");
		expect(t.log[0]?.outcome).toBe("refused");
	});

	it("another computer's request", async () => {
		const t = await setup();
		const result = await t.run(
			await t.request({ deviceId: "33333333-3333-4333-8333-333333333333" }),
		);
		expect(errorCode(result.out)).toBe("forbidden");
	});

	it("a chat that is not in this computer's store", async () => {
		const t = await setup();
		const result = await t.run(
			await t.request({ chatId: "44444444-4444-4444-8444-444444444444" }),
		);
		expect(errorCode(result.out)).toBe("not-found");
	});

	it("an expired, forged or foreign-key envelope", async () => {
		const t = await setup();
		const other = await generateTurnBoxKeyPair();
		const expired = await t.request({ expiresAt: Date.now() - 1_000 });
		expect(errorCode((await t.run(expired)).out)).toBe("expired");
		const forged = await t.request({ envelope: "ytrq1.e30.AAAA" });
		expect(errorCode((await t.run(forged)).out)).toBe("expired");
		const foreign = await issueReadRequest(other.privateKey, {
			userId: ACCOUNT,
			chatId: CHAT,
			deviceId: DEVICE,
			op: "page",
			argsDigest: await argsDigest({}),
			viewerId: "viewer-session-1",
			viewerLabel: "x",
		});
		expect(
			errorCode((await t.run(await t.request({ envelope: foreign }))).out),
		).toBe("expired");
	});

	it("a replayed envelope, even when the hub's own check was bypassed", async () => {
		const t = await setup();
		const frame = await t.request();
		expect((await t.run(frame)).terminal?.t).toBe("end");
		const again = { ...frame, reqId: "req-replay-padding" };
		expect(errorCode((await t.run(again)).out)).toBe("replayed");
	});

	it("arguments that differ from what the edge signed", async () => {
		const t = await setup();
		const frame = await t.request({
			op: "page",
			args: { turns: 30 },
			signedArgs: { turns: 1 },
		});
		expect(errorCode((await t.run(frame)).out)).toBe("forbidden");
	});

	it("an unknown op", async () => {
		const t = await setup();
		expect(
			errorCode((await t.run(await t.request({ op: "delete" }))).out),
		).toBe("bad-request");
	});

	it("every read when the computer's remote reads setting is off", async () => {
		const t = await setup({ remoteReads: false });
		expect(errorCode((await t.run(await t.request())).out)).toBe("reads-off");
	});

	it("carries a code, never text from the chat, when the store fails", async () => {
		const t = await setup({
			handler: fakeStore({
				page: async () => {
					throw new Error("secret: the user's message text");
				},
			}),
		});
		const result = await t.run(await t.request());
		expect(result.out.at(-1)).toMatchObject({ t: "err", code: "internal" });
		expect(JSON.stringify(result.out)).not.toContain("secret");
	});
});

describe("first-read approval", () => {
	it("holds the request while a person is asked, then serves on allow", async () => {
		const holds: number[] = [];
		const t = await setup({
			decide: async (_viewer, hold) => {
				hold(60_000);
				holds.push(60_000);
				return "allow";
			},
		});
		const result = await t.run(await t.request());
		expect(result.out[0]).toMatchObject({ t: "hold", ms: 60_000 });
		expect(result.terminal?.t).toBe("end");
		expect(holds).toEqual([60_000]);
	});

	it("denies on no, and on a decision that never comes (the product wrapper times out to deny)", async () => {
		const t = await setup({ decide: async () => "deny" });
		const result = await t.run(await t.request());
		expect(result.out.at(-1)).toMatchObject({ t: "err", code: "denied" });
		expect(t.log[0]?.outcome).toBe("denied");
		expect(result.lines).toEqual([]);
	});
});
