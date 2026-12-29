import { expect, it, vi } from "vitest";
import type { LocalChatPage } from "#/domain/local-chat-reads";
import { localSideChatId } from "#/domain/side-chat";
import { createLocalSessionSource } from "./local-session-source";

const MAIN = "11111111-1111-4111-8111-111111111111";
const SIDE = localSideChatId(MAIN);

function setup(options: { older?: boolean; declines?: string } = {}) {
	const sent: Record<string, unknown>[] = [];
	const items: { kind: string; id: string; text: string }[] = [];
	const bridge = {
		...(options.older ? {} : { sideChats: true as const }),
		list: async () => ({ available: true, chats: [] }),
		page: async ({ chatId }: { chatId: string }): Promise<LocalChatPage> =>
			chatId === SIDE && items.length
				? ({
						local: true,
						chatId,
						items,
						hasOlderItems: false,
						pageFound: true,
						token: { rev: 1, count: 1 },
						turnStatus: "running",
						fields: null,
					} as unknown as LocalChatPage)
				: { local: false, reason: "absent" },
		detail: vi.fn(async () => ({ local: true, json: "{}" })),
		queued: async () => [],
		rememberView: async () => undefined,
		send: async (input: Record<string, unknown>) => {
			sent.push(input);
			if (options.declines) return { started: false, reason: options.declines };
			items.push({
				kind: "userMessage",
				id: String(input.messageId),
				text: String(input.text),
			});
			return { started: true, turnId: "t", messageId: input.messageId };
		},
	};
	const server = {
		detail: vi.fn(),
		queued: vi.fn(),
		session: vi.fn(),
		delta: vi.fn(),
		older: vi.fn(),
	};
	const source = createLocalSessionSource({
		bridge: bridge as never,
		server: server as never,
	});
	return { source, server, sent };
}

const message = {
	parentId: MAIN,
	text: "What is Main doing?",
	modelId: "local/claude-code/haiku",
	messageId: "m1",
};

it("sends to the side chat of the chat on this computer, and never asks the server", async () => {
	const { source, server, sent } = setup();
	expect(await source.sideChat(MAIN)).toEqual({ sessionId: null, view: null });
	expect(await source.sendSideChat(message)).toMatchObject({
		sessionId: SIDE,
		view: {
			turnStatus: "running",
			listedModelId: message.modelId,
			items: [{ text: message.text }],
		},
	});
	expect(sent).toMatchObject([{ chatId: SIDE, sideOf: MAIN }]);
	expect(await source.sideChat(MAIN)).toMatchObject({ sessionId: SIDE });
	// A tool call opened in the side chat is read here too.
	await source.detail({ sessionId: SIDE, itemId: "x" } as never);
	for (const read of Object.values(server)) expect(read).not.toHaveBeenCalled();
});

it("says an older app needs the next version, and sends nothing", async () => {
	const { source, sent } = setup({ older: true });
	await expect(source.sendSideChat(message)).rejects.toThrow(
		"need the next version",
	);
	expect(sent).toEqual([]);
});

it("says a declined message was not sent", async () => {
	const { source } = setup({ declines: "no-local-copy" });
	await expect(source.sendSideChat(message)).rejects.toThrow(
		"Nothing was sent.",
	);
});
