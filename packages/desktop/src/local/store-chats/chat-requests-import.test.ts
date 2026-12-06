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
