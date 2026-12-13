import { describe, expect, it } from "vitest";
import {
	argsDigest,
	type DeviceToHub,
	type HubToDevice,
} from "#/domain/device-hub-protocol";
import type { ChannelCall, RemoteScope } from "#/domain/remote-channel";
import {
	generateSealingKey,
	sealedContext,
	sealToPublicKey,
	toBase64Url,
} from "#/domain/sealed-box";
import {
	generateTurnBoxKeyPair,
	issueReadRequest,
} from "#/domain/turn-box-grant";
import {
	type ChannelHandler,
	type LiveReadHandler,
	LiveReadService,
	type ReadApprovals,
	type ReadLogEntry,
} from "./device-live-reads";

/**
 * The computer's side of the web's channel (src/domain/remote-channel.ts): the
 * same re-check as a live read, then the request is opened with this
 * computer's key for exactly this chat and request id, and decided by the
 * scope the call needs. The computer is the authority: a browser without a
 * scope is refused here, whatever the web showed.
 */
const DEVICE = "11111111-1111-4111-8111-111111111111";
const CHAT = "22222222-2222-4222-8222-222222222222";
const OTHER_CHAT = "33333333-3333-4333-8333-333333333333";
const ACCOUNT = "user-1";
const VIEWER = "viewer-session-1";

type Req = Extract<HubToDevice, { t: "req" }>;

function store(channel?: ChannelHandler): LiveReadHandler {
	return {
		has: (chatId) => chatId === CHAT,
		page: async () => ({ items: [] }),
		since: async () => ({}),
		subscribe: async () => undefined,
		detail: async () => null,
		blob: async () => null,
		canvas: async () => null,
		files: async () => null,
		titles: async () => ({}),
		...(channel ? { channel } : {}),
	};
}

async function setup(
	options: {
		channel?: ChannelHandler | null;
		decide?: ReadApprovals["decide"];
		knownOps?: readonly string[];
	} = {},
) {
	const keys = await generateTurnBoxKeyPair();
	const sealing = await generateSealingKey();
	const served: { chatId: string; call: ChannelCall; viewer: string }[] = [];
	const asked: RemoteScope[] = [];
	const log: ReadLogEntry[] = [];
	const channel: ChannelHandler =
		options.channel ??
		(async (chatId, call, context) => {
			served.push({ chatId, call, viewer: context.viewer.id });
			if (call.m === "files.list")
				return { ok: true, data: { paths: ["README.md"], truncated: false } };
			if (call.m === "files.read") return { ok: false, code: "not-found" };
			return { ok: true, data: { done: true } };
		});
	const service = new LiveReadService({
		deviceId: DEVICE,
		account: ACCOUNT,
		edgeKey: async () => keys.publicKey,
		handler: store(options.channel === null ? undefined : channel),
		remoteReads: () => true,
		approvals: {
			decide:
				options.decide ??
				(async (_viewer, _hold, scope) => {
					asked.push(scope ?? "read");
					return "allow";
				}),
			log: (entry) => log.push(entry),
		},
		sealingKeys: () => [sealing],
		...(options.knownOps ? { knownOps: options.knownOps } : {}),
	});
	let counter = 0;
	async function sealed(value: unknown, requestId: string, chatId = CHAT) {
		return toBase64Url(
			await sealToPublicKey(
				sealing.publicKey,
				new TextEncoder().encode(
					typeof value === "string" ? value : JSON.stringify(value),
				),
				sealedContext(DEVICE, chatId, requestId),
			),
		);
	}
	async function request(
		call: unknown,
		input: { chatId?: string; sealedFor?: string; op?: string } = {},
	): Promise<Req> {
		counter++;
		const messageId = `channel-request-${counter}`;
		const args = {
			messageId,
			sealed: await sealed(
				{ v: 1, call },
				messageId,
				input.sealedFor ?? input.chatId ?? CHAT,
			),
		};
		return {
			t: "req",
			reqId: `req-${counter}-padding`,
			envelope: await issueReadRequest(keys.privateKey, {
				userId: ACCOUNT,
				chatId: input.chatId ?? CHAT,
				deviceId: DEVICE,
				op: input.op ?? "channel",
				argsDigest: await argsDigest(args),
				viewerId: VIEWER,
				viewerLabel: "Chrome on Mac",
			}),
			args: args as never,
			window: 4,
		};
	}
	async function run(frame: Req) {
		const out: DeviceToHub[] = [];
		await service.handle(frame, (sent) => {
			out.push(sent);
			if (sent.t === "chunk") service.credit(frame.reqId, 1);
		});
		const text = out
			.filter((f): f is Extract<DeviceToHub, { t: "chunk" }> => f.t === "chunk")
			.map((f) => f.data)
			.join("");
		return {
			lines: text
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line) as { t: string; data?: unknown }),
			terminal: out.at(-1),
		};
	}
	return { service, served, asked, log, request, run, sealed };
}

describe("a channel call", () => {
	it("is opened with this computer's key, decided as a read, served for the chat it names, and ends", async () => {
		const t = await setup();
		const result = await t.run(await t.request({ m: "files.list" }));
		expect(result.lines).toEqual([
			{ t: "result", data: { paths: ["README.md"], truncated: false } },
		]);
		expect(result.terminal?.t).toBe("end");
		expect(t.asked).toEqual(["read"]);
		expect(t.served).toEqual([
			{ chatId: CHAT, call: { m: "files.list" }, viewer: VIEWER },
		]);
		expect(t.log[0]).toMatchObject({ op: "channel", outcome: "served" });
	});

	it("asks for Edit before a save, and a browser without it is refused with the scope it lacks", async () => {
		const asked: (RemoteScope | undefined)[] = [];
		const t = await setup({
			decide: async (_viewer, _hold, scope) => {
				asked.push(scope);
				return scope === "edit" ? "deny" : "allow";
			},
		});
		const save = await t.run(
			await t.request({
				m: "files.write",
				path: "README.md",
				text: "hi",
				base: { overwrite: true },
			}),
		);
		// The browser itself first, then the scope.
		expect(asked).toEqual([undefined, "edit"]);
		expect(save.terminal).toMatchObject({ t: "err", code: "scope-edit" });
		expect(t.served).toEqual([]);
		// Reading still works for the same browser.
		const read = await t.run(await t.request({ m: "files.list" }));
		expect(read.terminal?.t).toBe("end");
	});

	it("a browser refused outright is denied, whatever it asked", async () => {
		const t = await setup({ decide: async () => "deny" });
		const result = await t.run(await t.request({ m: "files.list" }));
		expect(result.terminal).toMatchObject({ t: "err", code: "denied" });
		expect(t.served).toEqual([]);
	});

	it("does not open for another chat or request id, and a call this app does not know is refused as bad input", async () => {
		const t = await setup();
		const moved = await t.run(
			await t.request({ m: "files.list" }, { sealedFor: OTHER_CHAT }),
		);
		expect(moved.terminal).toMatchObject({ t: "err", code: "bad-input" });
		const unknown = await t.run(await t.request({ m: "shell.exec" }));
		expect(unknown.terminal).toMatchObject({ t: "err", code: "bad-input" });
		expect(t.served).toEqual([]);
	});

	it("names only a chat this computer holds", async () => {
		const t = await setup();
		const result = await t.run(
			await t.request({ m: "files.list" }, { chatId: OTHER_CHAT }),
		);
		expect(result.terminal).toMatchObject({ t: "err", code: "not-found" });
	});

	it("passes the handler's refusal code on", async () => {
		const t = await setup();
		const result = await t.run(
			await t.request({ m: "files.read", path: "gone.ts" }),
		);
		expect(result.terminal).toMatchObject({ t: "err", code: "not-found" });
	});

	it("is unsupported in an app that serves no channel", async () => {
		const t = await setup({ channel: null });
		const result = await t.run(await t.request({ m: "hello" }));
		expect(result.terminal).toMatchObject({ t: "err", code: "unsupported" });
	});
});

describe("an app from before the channel", () => {
	it("answers the op with bad-request at once, which the web reads as 'update the app'", async () => {
		const t = await setup({ knownOps: ["page", "list"] });
		const result = await t.run(await t.request({ m: "files.list" }));
		expect(result.terminal).toMatchObject({ t: "err", code: "bad-request" });
		expect(t.served).toEqual([]);
	});
});

describe("revoking a browser", () => {
	it("ends its requests in flight at once, and nobody else's", async () => {
		let release: () => void = () => undefined;
		const t = await setup({
			channel: async (_chatId, _call, context) => {
				await new Promise<void>((resolve) => {
					release = resolve;
					context.signal.addEventListener("abort", () => resolve(), {
						once: true,
					});
				});
				return { ok: true, data: { late: true } };
			},
		});
		const frames: DeviceToHub[] = [];
		const running = t.service.handle(
			await t.request({ m: "files.list" }),
			(sent) => frames.push(sent),
		);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(t.service.cancelViewer("someone-else")).toBe(0);
		expect(t.service.cancelViewer(VIEWER)).toBe(1);
		await running;
		release();
		expect(frames.at(-1)).toMatchObject({ t: "err", code: "revoked" });
		expect(frames.some((frame) => frame.t === "chunk")).toBe(false);
	});
});
