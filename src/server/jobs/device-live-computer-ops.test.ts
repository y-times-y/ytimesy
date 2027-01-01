import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	argsDigest,
	COMPUTER_LIST_CHAT,
	type DeviceToHub,
	type HubToDevice,
} from "#/domain/device-hub-protocol";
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
import { ReadApprovalCenter } from "../../../packages/desktop/src/local/read-approvals";
import {
	type LiveReadHandler,
	LiveReadService,
	type ReadApprovals,
	type ReadLogEntry,
} from "./device-live-reads";

/**
 * The computer's side of the computer ops (list, send, stop, place): the
 * same re-check as a chat read (signature, device, account, arguments digest,
 * single-use nonce, the reads setting, the first-read approval), plus: a send
 * is opened with this computer's key only for the chat and message it names,
 * and a write that starts a chat needs the person's remote-starts setting as
 * the edge signed it.
 */
const DEVICE = "11111111-1111-4111-8111-111111111111";
const CHAT = "22222222-2222-4222-8222-222222222222";
const NEW_CHAT = "44444444-4444-4444-8444-444444444444";
const ACCOUNT = "user-1";

type Req = Extract<HubToDevice, { t: "req" }>;

type Calls = {
	list: unknown[];
	send: { chatId: string; input: unknown }[];
	stop: string[];
	place: unknown[];
};

function fakeStore(calls: Calls): LiveReadHandler {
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
		list: async (args) => {
			calls.list.push(args);
			return { rows: [{ id: CHAT, title: "A chat" }], groups: [] };
		},
		send: async (chatId, input) => {
			calls.send.push({ chatId, input });
			return { ok: true, data: { status: "accepted" } };
		},
		stop: async (chatId) => {
			calls.stop.push(chatId);
			return { ok: true, data: { stopped: true } };
		},
		place: async (input) => {
			calls.place.push(input);
			return { ok: true, data: { chatId: NEW_CHAT } };
		},
	};
}

async function setup(
	options: {
		handler?: (calls: Calls) => LiveReadHandler;
		remoteReads?: boolean;
		decide?: ReadApprovals["decide"];
	} = {},
) {
	const keys = await generateTurnBoxKeyPair();
	const sealing = await generateSealingKey();
	const calls: Calls = { list: [], send: [], stop: [], place: [] };
	const log: ReadLogEntry[] = [];
	const approvals: ReadApprovals = {
		decide: options.decide ?? (async () => "allow"),
		log: (entry) => log.push(entry),
	};
	const service = new LiveReadService({
		deviceId: DEVICE,
		account: ACCOUNT,
		edgeKey: async () => keys.publicKey,
		handler: (options.handler ?? fakeStore)(calls),
		remoteReads: () => options.remoteReads ?? true,
		approvals,
		sealingKeys: () => [sealing],
	});
	let counter = 0;
	async function request(input: {
		op: string;
		chatId?: string;
		args?: Record<string, unknown>;
		userId?: string;
		deviceId?: string;
		signedArgs?: Record<string, unknown>;
		envelope?: string;
	}): Promise<Req> {
		const args = input.args ?? {};
		counter++;
		return {
			t: "req",
			reqId: `req-${counter}-padding`,
			envelope:
				input.envelope ??
				(await issueReadRequest(keys.privateKey, {
					userId: input.userId ?? ACCOUNT,
					chatId: input.chatId ?? COMPUTER_LIST_CHAT,
					deviceId: input.deviceId ?? DEVICE,
					op: input.op,
					argsDigest: await argsDigest(input.signedArgs ?? args),
					viewerId: "viewer-session-1",
					viewerLabel: "Chrome on Mac",
				})),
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
			out,
			lines: text
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line) as { t: string; data?: unknown }),
			terminal: out.at(-1),
		};
	}
	/** A web send: the message sealed to this computer's key for a chat and message id. */
	async function sealed(
		chatId: string,
		messageId: string,
		message: unknown = { v: 1, text: "hello", modelId: "local:x:y" },
		contextChat = chatId,
	) {
		return toBase64Url(
			await sealToPublicKey(
				sealing.publicKey,
				new TextEncoder().encode(JSON.stringify(message)),
				sealedContext(DEVICE, contextChat, messageId),
			),
		);
	}
	return { service, calls, log, request, run, sealed };
}

describe("the list", () => {
	it("answers from the handler for a placeholder chat, and ends", async () => {
		const t = await setup();
		const result = await t.run(
			await t.request({ op: "list", args: { limit: 20, query: "fix" } }),
		);
		expect(result.lines[0]).toEqual({
			t: "result",
			data: { rows: [{ id: CHAT, title: "A chat" }], groups: [] },
		});
		expect(result.terminal?.t).toBe("end");
		expect(t.calls.list).toEqual([{ limit: 20, query: "fix" }]);
		expect(t.log[0]).toMatchObject({ op: "list", outcome: "served" });
	});

	it("is refused when reads are off, when another user or computer is named, and when the person says no", async () => {
		const off = await setup({ remoteReads: false });
		expect(
			(await off.run(await off.request({ op: "list" }))).terminal,
		).toMatchObject({ t: "err", code: "reads-off" });
		const t = await setup();
		expect(
			(await t.run(await t.request({ op: "list", userId: "mallory" })))
				.terminal,
		).toMatchObject({ t: "err", code: "forbidden" });
		expect(
			(
				await t.run(
					await t.request({
						op: "list",
						deviceId: "33333333-3333-4333-8333-333333333333",
					}),
				)
			).terminal,
		).toMatchObject({ t: "err", code: "forbidden" });
		const denied = await setup({ decide: async () => "deny" });
		expect(
			(await denied.run(await denied.request({ op: "list" }))).terminal,
		).toMatchObject({ t: "err", code: "denied" });
		expect(denied.calls.list).toEqual([]);
	});

	it("refuses arguments that were swapped after signing, and a replayed envelope", async () => {
		const t = await setup();
		const swapped = await t.request({
			op: "list",
			args: { limit: 100 },
			signedArgs: { limit: 1 },
		});
		expect((await t.run(swapped)).terminal).toMatchObject({
			code: "forbidden",
		});
		const first = await t.request({ op: "list" });
		expect((await t.run(first)).terminal?.t).toBe("end");
		const replay = { ...first, reqId: "req-replay-padding" };
		expect((await t.run(replay)).terminal).toMatchObject({ code: "replayed" });
	});
});

describe("a send", () => {
	it("opens the message sealed for this chat and message, and hands it to the computer's own send", async () => {
		const t = await setup();
		const result = await t.run(
			await t.request({
				op: "send",
				chatId: CHAT,
				args: {
					messageId: "message-0001",
					sealed: await t.sealed(CHAT, "message-0001"),
					starts: false,
				},
			}),
		);
		expect(result.lines[0]).toEqual({
			t: "result",
			data: { status: "accepted" },
		});
		expect(t.calls.send).toEqual([
			{
				chatId: CHAT,
				input: {
					messageId: "message-0001",
					message: { v: 1, text: "hello", modelId: "local:x:y" },
				},
			},
		]);
	});

	it("refuses a message sealed for another chat or message id, and bytes that are not a sealed message", async () => {
		const t = await setup();
		const forOtherChat = await t.sealed(
			CHAT,
			"message-0002",
			undefined,
			"99999999-9999-4999-8999-999999999999",
		);
		expect(
			(
				await t.run(
					await t.request({
						op: "send",
						chatId: CHAT,
						args: {
							messageId: "message-0002",
							sealed: forOtherChat,
							starts: true,
						},
					}),
				)
			).terminal,
		).toMatchObject({ code: "bad-request" });
		expect(
			(
				await t.run(
					await t.request({
						op: "send",
						chatId: CHAT,
						args: { messageId: "message-0003", sealed: "AAAA", starts: true },
					}),
				)
			).terminal,
		).toMatchObject({ code: "bad-request" });
		const notAMessage = await t.sealed(CHAT, "message-0004", { v: 2, text: 1 });
		expect(
			(
				await t.run(
					await t.request({
						op: "send",
						chatId: CHAT,
						args: {
							messageId: "message-0004",
							sealed: notAMessage,
							starts: true,
						},
					}),
				)
			).terminal,
		).toMatchObject({ code: "bad-request" });
		expect(t.calls.send).toEqual([]);
	});

	it("needs a chat this computer holds, unless it starts one, and starting one needs the signed setting", async () => {
		const t = await setup();
		const toUnknown = await t.run(
			await t.request({
				op: "send",
				chatId: NEW_CHAT,
				args: {
					messageId: "message-0005",
					sealed: await t.sealed(NEW_CHAT, "message-0005"),
					starts: true,
				},
			}),
		);
		expect(toUnknown.terminal).toMatchObject({ code: "not-found" });
		const startsOff = await t.run(
			await t.request({
				op: "send",
				chatId: NEW_CHAT,
				args: {
					messageId: "message-0006",
					sealed: await t.sealed(NEW_CHAT, "message-0006"),
					newChat: { projectId: "p1", folderId: "f1" },
					starts: false,
				},
			}),
		);
		expect(startsOff.terminal).toMatchObject({ code: "starts-off" });
		const startsOn = await t.run(
			await t.request({
				op: "send",
				chatId: NEW_CHAT,
				args: {
					messageId: "message-0007",
					sealed: await t.sealed(NEW_CHAT, "message-0007"),
					newChat: { projectId: "p1", folderId: "f1" },
					starts: true,
				},
			}),
		);
		expect(startsOn.terminal?.t).toBe("end");
		expect(t.calls.send[0]).toMatchObject({
			chatId: NEW_CHAT,
			input: { newChat: { projectId: "p1", folderId: "f1" } },
		});
	});

	it("is denied by the person's first-read approval before anything is opened", async () => {
		const t = await setup({ decide: async () => "deny" });
		const result = await t.run(
			await t.request({
				op: "send",
				chatId: CHAT,
				args: {
					messageId: "message-0008",
					sealed: await t.sealed(CHAT, "message-0008"),
					starts: true,
				},
			}),
		);
		expect(result.terminal).toMatchObject({ code: "denied" });
		expect(t.calls.send).toEqual([]);
	});

	it("passes the computer's own refusal through as a code", async () => {
		const t = await setup({
			handler: (calls) => ({
				...fakeStore(calls),
				send: async () => ({ ok: false, code: "busy" }),
			}),
		});
		const result = await t.run(
			await t.request({
				op: "send",
				chatId: CHAT,
				args: {
					messageId: "message-0009",
					sealed: await t.sealed(CHAT, "message-0009"),
					starts: true,
				},
			}),
		);
		expect(result.terminal).toMatchObject({ code: "busy" });
	});
});

describe("stop and place", () => {
	it("stops a turn of a chat this computer holds, and says not-found for another", async () => {
		const t = await setup();
		const stopped = await t.run(await t.request({ op: "stop", chatId: CHAT }));
		expect(stopped.lines[0]).toEqual({ t: "result", data: { stopped: true } });
		expect(t.calls.stop).toEqual([CHAT]);
		const unknown = await t.run(
			await t.request({ op: "stop", chatId: NEW_CHAT }),
		);
		expect(unknown.terminal).toMatchObject({ code: "not-found" });
	});

	it("places a new chat only with the signed setting on, and returns the chat's id", async () => {
		const t = await setup();
		const args = { newChat: { projectId: "p1", folderId: "f1" } };
		expect(
			(
				await t.run(
					await t.request({ op: "place", args: { ...args, starts: false } }),
				)
			).terminal,
		).toMatchObject({ code: "starts-off" });
		const placed = await t.run(
			await t.request({ op: "place", args: { ...args, starts: true } }),
		);
		expect(placed.lines[0]).toEqual({
			t: "result",
			data: { chatId: NEW_CHAT },
		});
		expect(t.calls.place).toEqual([{ ...args }]);
		expect(
			(await t.run(await t.request({ op: "place", args: { starts: true } })))
				.terminal,
		).toMatchObject({ code: "bad-request" });
	});

	it("says unsupported when the handler does not serve a computer op", async () => {
		const t = await setup({
			handler: (calls) => {
				const {
					list: _list,
					send: _send,
					stop: _stop,
					place: _place,
					...rest
				} = fakeStore(calls);
				return rest;
			},
		});
		expect(
			(await t.run(await t.request({ op: "list" }))).terminal,
		).toMatchObject({
			code: "unsupported",
		});
	});
});

describe("another device on the same account, with the computer's own rule (read-approvals.ts)", () => {
	let directory: string;
	beforeEach(() => {
		directory = fs.mkdtempSync(path.join(os.tmpdir(), "yt-ops-access-"));
	});
	afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));
	const ruled = async (remoteReads = true) => {
		const ask = vi.fn(async () => false);
		const center = new ReadApprovalCenter({ directory, ask });
		const t = await setup({
			remoteReads,
			decide: (viewer, hold) => center.decide(viewer, hold),
		});
		const send = async () =>
			t.run(
				await t.request({
					op: "send",
					chatId: CHAT,
					args: {
						messageId: "message-0101",
						sealed: await t.sealed(CHAT, "message-0101"),
					},
				}),
			);
		const stop = async () =>
			t.run(await t.request({ op: "stop", chatId: CHAT }));
		return { t, ask, send, stop };
	};

	it("messages and stops a chat with no question", async () => {
		const { t, ask, send, stop } = await ruled();
		expect((await send()).terminal?.t).toBe("end");
		expect((await stop()).terminal?.t).toBe("end");
		expect(t.calls.send).toHaveLength(1);
		expect(t.calls.stop).toEqual([CHAT]);
		expect(ask).not.toHaveBeenCalled();
	});

	it("does neither while the computer lets no other device in", async () => {
		const { t, send, stop } = await ruled(false);
		expect((await send()).terminal).toMatchObject({ code: "reads-off" });
		expect((await stop()).terminal).toMatchObject({ code: "reads-off" });
		expect(t.calls.send).toEqual([]);
		expect(t.calls.stop).toEqual([]);
	});

	it("still starts no new chat without the computer's own setting for that", async () => {
		const { t } = await ruled();
		const place = await t.run(
			await t.request({
				op: "place",
				args: { newChat: { projectId: "p1", folderId: "f1" } },
			}),
		);
		expect(place.terminal).toMatchObject({ code: "starts-off" });
		expect(t.calls.place).toEqual([]);
	});
});
