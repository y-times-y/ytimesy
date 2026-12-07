import { expect, it } from "vitest";
import { createChatsCall } from "../chats-bridge.ts";
import { parseChatsRequest } from "./chat-requests.ts";

it("takes a stop request with a chat id, nothing else", () => {
	expect(parseChatsRequest({ op: "stop", chatId: "abc" })).toEqual({
		op: "stop",
		chatId: "abc",
	});
	expect(parseChatsRequest({ op: "stop", chatId: "" })).toBeNull();
	expect(parseChatsRequest({ op: "stop" })).toBeNull();
	expect(
		parseChatsRequest({ op: "stop", chatId: "a".repeat(201) }),
	).toBeNull();
	// Extra fields from the page are dropped.
	expect(
		parseChatsRequest({ op: "stop", chatId: "abc", turnId: "x" }),
	).toEqual({ op: "stop", chatId: "abc" });
});

it("answers false when no runner is there to stop anything", async () => {
	const call = createChatsCall(() => null);
	expect(await call({ op: "stop", chatId: "abc" })).toBe(false);
});
