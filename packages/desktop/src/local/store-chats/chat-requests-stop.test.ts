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
	expect(parseChatsRequest({ op: "stop", chatId: "a".repeat(201) })).toBeNull();
	// Extra fields from the page are dropped.
	expect(parseChatsRequest({ op: "stop", chatId: "abc", turnId: "x" })).toEqual(
		{ op: "stop", chatId: "abc" },
	);
});

it("takes Send now and Edit on a waiting message, and drops a change it does not know", () => {
	const parse = (change: unknown) =>
		parseChatsRequest({ op: "queued", chatId: "abc", change });
	expect(parse({ act: "send", messageId: "m", more: 1 })).toEqual({
		op: "queued",
		chatId: "abc",
		change: { act: "send", messageId: "m" },
	});
	expect(parse({ act: "edit", messageId: "m", text: "new" })).toMatchObject({
		change: { act: "edit", messageId: "m", text: "new" },
	});
	for (const bad of [
		{ act: "edit", messageId: "m", text: " " },
		{ act: "edit", messageId: "m" },
		{ act: "start", messageId: "m" },
		{ act: "send" },
	])
		expect(parse(bad)).toEqual({ op: "queued", chatId: "abc" });
});

it("answers false when no runner is there to stop anything", async () => {
	const call = createChatsCall(() => null);
	expect(await call({ op: "stop", chatId: "abc" })).toBe(false);
});

it("takes the folder of a new chat the person types in, and drops one that is not a path's length", () => {
	const ready = { op: "ready", chatId: "abc", modelId: "m" };
	expect(parseChatsRequest({ ...ready, newIn: "/work/app" })).toEqual({
		...ready,
		newIn: "/work/app",
	});
	for (const newIn of ["", 1, "a".repeat(4097)])
		expect(parseChatsRequest({ ...ready, newIn })).toEqual(ready);
});
