import { describe, expect, it } from "vitest";
import type { LocalQueueOutcome } from "../../../../src/server/jobs/local-queue.ts";
import type { LocalSendRequest } from "../../../../src/server/jobs/local-send.ts";
import { computerOptions } from "./computer-ops.ts";

/**
 * What the computer does for the web's send, start and stop: the same local
 * send as a message typed in the app's window, a new chat only in a folder
 * this computer allows (named by the opaque id it gave), and a message the
 * chat already holds is accepted once.
 */
const CHAT = "22222222-2222-4222-8222-222222222222";
const NEW = "44444444-4444-4444-8444-444444444444";
const ALLOWED = "/Users/ada/code/app";

function setup(
	outcome: LocalQueueOutcome | "throw" = {
		started: true,
		turnId: "t1",
	} as never,
	held = false,
) {
	const requests: LocalSendRequest[] = [];
	const stopped: string[] = [];
	const models: [string, string][] = [];
	const options = computerOptions({
		folders: () => [ALLOWED],
		folderId: (folder) => `id:${folder}`,
		projectIdOf: (folder) => `local-of:${folder}`,
		holds: () => held,
		startLocal: async (request) => {
			requests.push(request);
			if (outcome === "throw") throw new Error("boom");
			return outcome;
		},
		stopLocal: (chatId) => {
			stopped.push(chatId);
			return chatId === CHAT;
		},
		newId: () => NEW,
		noteModel: (chatId, modelId) => models.push([chatId, modelId]),
	});
	return { options, requests, stopped, models };
}

const message = { v: 1 as const, text: "hello", modelId: "local:x:y" };

describe("a send from the web", () => {
	it("starts the computer's own send with the message's id and a fresh turn id", async () => {
		const { options, requests } = setup();
		const answer = await options.send?.(CHAT, {
			messageId: "message-0001",
			message: { ...message, variant: "high" },
		});
		expect(answer).toEqual({ ok: true, data: { status: "accepted" } });
		expect(requests).toHaveLength(1);
		expect(requests[0]).toMatchObject({
			chatId: CHAT,
			text: "hello",
			modelId: "local:x:y",
			variant: "high",
			messageId: "message-0001",
			clientTurnId: NEW,
		});
		expect(requests[0]?.newChat).toBeUndefined();
	});

	it("says queued when the chat is busy and the message waits behind a turn", async () => {
		const { options } = setup({
			started: false,
			queued: true,
			position: 2,
		} as never);
		expect(
			await options.send?.(CHAT, { messageId: "message-0002", message }),
		).toEqual({ ok: true, data: { status: "queued" } });
	});

	it("takes a message the chat already holds once, without starting it again", async () => {
		const { options, requests } = setup(undefined, true);
		expect(
			await options.send?.(CHAT, { messageId: "message-0003", message }),
		).toEqual({ ok: true, data: { status: "accepted" } });
		expect(requests).toEqual([]);
	});

	it("starts a new chat in the allowed folder the id names, and never in another", async () => {
		const { options, requests } = setup();
		const ok = await options.send?.(NEW, {
			messageId: "message-0004",
			message,
			newChat: { projectId: "p1", folderId: `id:${ALLOWED}` },
		});
		expect(ok).toEqual({ ok: true, data: { status: "accepted" } });
		expect(requests[0]?.newChat).toEqual({
			projectId: `local-of:${ALLOWED}`,
			folder: ALLOWED,
		});
		const refused = await options.send?.(NEW, {
			messageId: "message-0005",
			message,
			newChat: { projectId: "p1", folderId: "id:/etc" },
		});
		expect(refused).toEqual({ ok: false, code: "not-found" });
		expect(requests).toHaveLength(1);
	});

	it("turns a decline into a code, and a failure into computer-off", async () => {
		const busy = setup({ started: false, reason: "turn-running" } as never);
		expect(
			await busy.options.send?.(CHAT, { messageId: "message-0006", message }),
		).toEqual({ ok: false, code: "busy" });
		const off = setup({ started: false, reason: "off" } as never);
		expect(
			await off.options.send?.(CHAT, { messageId: "message-0007", message }),
		).toEqual({ ok: false, code: "computer-off" });
		const other = setup({ started: false, reason: "empty" } as never);
		expect(
			await other.options.send?.(CHAT, { messageId: "message-0008", message }),
		).toEqual({ ok: false, code: "bad-request" });
		const thrown = setup("throw");
		expect(
			await thrown.options.send?.(CHAT, { messageId: "message-0009", message }),
		).toEqual({ ok: false, code: "computer-off" });
	});
});

describe("the model of a send from the web", () => {
	it("becomes the chat's model on this computer once the computer takes the send (started or queued), so the app and the next read show it", async () => {
		const started = setup();
		await started.options.send?.(CHAT, {
			messageId: "message-0010",
			message: { ...message, modelId: "local/anthropic/claude-b" },
		});
		expect(started.models).toEqual([[CHAT, "local/anthropic/claude-b"]]);
		const queued = setup({
			started: false,
			queued: true,
			position: 1,
		} as never);
		await queued.options.send?.(CHAT, {
			messageId: "message-0011",
			message: { ...message, modelId: "local/anthropic/claude-b" },
		});
		expect(queued.models).toEqual([[CHAT, "local/anthropic/claude-b"]]);
	});

	it("is not kept when the computer refuses the send", async () => {
		const busy = setup({ started: false, reason: "turn-running" } as never);
		await busy.options.send?.(CHAT, { messageId: "message-0012", message });
		expect(busy.models).toEqual([]);
		const thrown = setup("throw");
		await thrown.options.send?.(CHAT, { messageId: "message-0013", message });
		expect(thrown.models).toEqual([]);
	});
});

describe("a start and a stop", () => {
	it("reserves a new chat id for a place; nothing is created until its first message", async () => {
		const { options, requests } = setup();
		expect(await options.start?.({ projectId: "p1", folder: ALLOWED })).toEqual(
			{
				ok: true,
				data: { chatId: NEW },
			},
		);
		expect(requests).toEqual([]);
	});

	it("stops the window's way and says whether a turn was running", () => {
		const { options, stopped } = setup();
		expect(options.stop?.(CHAT)).toBe(true);
		expect(options.stop?.(NEW)).toBe(false);
		expect(stopped).toEqual([CHAT, NEW]);
	});
});

describe("a new chat from the web", () => {
	it("belongs to this computer's own project of the folder, never to a project id the web named", async () => {
		const { options, requests } = setup();
		await options.send?.(NEW, {
			messageId: "message-0002",
			message,
			newChat: { projectId: "a-cloud-project", folderId: `id:${ALLOWED}` },
		});
		expect(requests[0]?.newChat).toEqual({
			projectId: `local-of:${ALLOWED}`,
			folder: ALLOWED,
		});
	});
});

describe("a send from the web to a project's Super agent", () => {
	const Y2 = "55555555-5555-4555-8555-555555555555";
	function withY2(exists: boolean) {
		const requests: LocalSendRequest[] = [];
		const options = computerOptions({
			folders: () => [ALLOWED],
			folderId: (folder) => `id:${folder}`,
			holds: () => false,
			startLocal: async (request) => {
				requests.push(request);
				return { started: true, turnId: "t1" } as never;
			},
			stopLocal: () => false,
			newId: () => NEW,
			y2Project: (chatId) =>
				chatId === Y2
					? {
							projectId: "local-0123456789abcdef",
							folder: "/Users/ada/code/shop",
						}
					: null,
			exists: () => exists,
		});
		return { options, requests };
	}

	it("starts its first message in the project's own folder, as the app's window does", async () => {
		const { options, requests } = withY2(false);
		expect(
			await options.send?.(Y2, { messageId: "message-0101", message }),
		).toEqual({ ok: true, data: { status: "accepted" } });
		expect(requests[0]?.newChat).toEqual({
			projectId: "local-0123456789abcdef",
			folder: "/Users/ada/code/shop",
		});
	});

	it("sends a later message as to any chat", async () => {
		const { options, requests } = withY2(true);
		await options.send?.(Y2, { messageId: "message-0102", message });
		expect(requests[0]?.newChat).toBeUndefined();
	});

	it("never takes a project or folder from the web for a chat that is not a Super agent", async () => {
		const { options, requests } = withY2(false);
		await options.send?.(CHAT, { messageId: "message-0103", message });
		expect(requests[0]?.newChat).toBeUndefined();
	});
});
