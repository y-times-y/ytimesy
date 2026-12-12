import { describe, expect, it } from "vitest";
import { parseChatsRequest } from "./chat-requests.ts";

const CHAT = "11111111-1111-4111-8111-111111111111";
const TURN = "22222222-2222-4222-8222-222222222222";

describe("a send that continues a coding agent's session", () => {
	const send = {
		op: "send",
		chatId: CHAT,
		text: "go on",
		modelId: "local:codex:gpt",
		clientTurnId: TURN,
	};
	it("keeps the imported payload the main process attaches, and refuses a malformed one", () => {
		const imported = {
			items: [{ kind: "notice", id: "i0", message: "Imported" }],
			messages: [{ role: "user", content: "hi" }],
			title: "T",
			source: "Claude Code",
			folder: "/work/app",
		};
		expect(parseChatsRequest({ ...send, imported })).toMatchObject({
			op: "send",
			imported,
		});
		expect(parseChatsRequest({ ...send, imported: { items: 1 } })).toBeNull();
		expect(parseChatsRequest({ ...send, imported: "x" })).toBeNull();
		expect(parseChatsRequest(send)).not.toHaveProperty("imported");
	});
});

describe("a second chat from the same session", () => {
	const copy = {
		op: "import-copy",
		chatId: CHAT,
		sessionKey: "a".repeat(24),
		turnId: TURN,
		items: [{ kind: "notice", id: "i0", message: "Imported" }],
		messages: [{ role: "user", content: "hi" }],
		title: "T",
		source: "Claude Code",
		folder: "/work/app",
		originalUpdatedAt: 2000,
	};
	it("takes the session, its history and the original's time", () => {
		expect(parseChatsRequest(copy)).toEqual(copy);
		expect(parseChatsRequest({ ...copy, title: 4 })).toMatchObject({
			title: null,
		});
	});
	it("refuses one without a chat id, a session, a history or a time", () => {
		expect(parseChatsRequest({ ...copy, chatId: "" })).toBeNull();
		expect(parseChatsRequest({ ...copy, sessionKey: 4 })).toBeNull();
		expect(parseChatsRequest({ ...copy, items: "x" })).toBeNull();
		expect(parseChatsRequest({ ...copy, originalUpdatedAt: "x" })).toBeNull();
		expect(parseChatsRequest({ ...copy, source: 1 })).toBeNull();
	});
	it("keeps the moment the history was read, when it is a number", () => {
		expect(parseChatsRequest({ ...copy, readAt: 2600 })).toMatchObject({
			readAt: 2600,
		});
		expect(parseChatsRequest({ ...copy, readAt: "x" })).not.toHaveProperty(
			"readAt",
		);
		expect(
			parseChatsRequest({
				op: "import-history",
				chatId: CHAT,
				turnId: TURN,
				items: [],
				messages: [],
				readAt: 5,
			}),
		).toMatchObject({ readAt: 5 });
		expect(
			parseChatsRequest({
				op: "import-refresh",
				chatId: CHAT,
				turnId: TURN,
				items: [],
				messages: [],
				originalUpdatedAt: 4,
				readAt: 5,
			}),
		).toMatchObject({ readAt: 5 });
	});
	it("lists the second chats with no input", () => {
		expect(parseChatsRequest({ op: "import-copies" })).toEqual({
			op: "import-copies",
		});
	});
});
