import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import { parseChatsRequest } from "./chat-requests.ts";
import { ChatStore } from "./store.ts";

let dir: string;
let store: ChatStore;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-send-"));
	store = ChatStore.open(dir, Buffer.alloc(32, 3));
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

const user = (id: string) =>
	({
		kind: "userMessage",
		id,
		text: id,
		timing: { startedAt: 1 },
	}) as unknown as SessionItem;
const answer = (id: string) =>
	({ kind: "agentMessage", id, text: id }) as unknown as SessionItem;

function turn(
	id: string,
	from: string,
	items: SessionItem[],
	messages: unknown[],
) {
	store.receiveTurn({
		chatId: "c1",
		turnId: id,
		epoch: "e",
		fromId: from,
		items,
		messages,
		messagesFrom: 0,
	});
}

it("takes a turn the server never held out of the chat: items, messages, row, and a newer revision", () => {
	turn(
		"t1",
		"u1",
		[user("u1"), answer("a1")],
		[{ role: "user", content: "1" }],
	);
	store.finalizeTurn({
		chatId: "c1",
		turnId: "t1",
		state: "completed",
		fromId: "u1",
		items: [user("u1"), answer("a1")],
	});
	const before = store.chats()[0]?.itemsRev as number;
	turn(
		"t2",
		"u2",
		[user("u2")],
		[
			{ role: "user", content: "1" },
			{ role: "user", content: "2" },
		],
	);
	// The first turn's items start the chat; the second turn follows them.
	expect(
		store.items("c1").map((entry) => (entry.item as { id: string }).id),
	).toEqual(["u1", "a1", "u2"]);
	store.discardTurn("c1", "t2");
	expect(
		store.items("c1").map((entry) => (entry.item as { id: string }).id),
	).toEqual(["u1", "a1"]);
	expect(store.turns().map((row) => row.id)).toEqual(["t1"]);
	expect(store.sendState("c1")).toEqual({ state: "idle", incomplete: false });
	expect(store.chats()[0]?.itemsRev).toBeGreaterThan(before);
	expect(store.lastTurnState("c1")).toBe("completed");
});

it("a refused first send leaves no empty chat behind, and a chat with earlier turns stays", () => {
	// A new chat whose first send the server refused: nothing of it remains.
	turn("t1", "u1", [user("u1")], [{ role: "user", content: "1" }]);
	expect(store.chats().map((chat) => chat.id)).toEqual(["c1"]);
	store.discardTurn("c1", "t1");
	expect(store.chats()).toEqual([]);
	expect(store.items("c1")).toEqual([]);
	expect(store.sendState("c1")).toBeNull();
	// The same chat id sends again (the retry): it starts clean.
	turn("t2", "u2", [user("u2")], [{ role: "user", content: "again" }]);
	expect(store.chats().map((chat) => chat.id)).toEqual(["c1"]);
	store.finalizeTurn({
		chatId: "c1",
		turnId: "t2",
		state: "completed",
		fromId: "u2",
		items: [user("u2"), answer("a2")],
	});
	// A refused follow-up in a chat that already has a turn keeps the chat.
	turn("t3", "u3", [user("u3")], [{ role: "user", content: "3" }]);
	store.discardTurn("c1", "t3");
	expect(store.chats().map((chat) => chat.id)).toEqual(["c1"]);
});

it("knows nothing about a chat it never held", () => {
	expect(store.sendState("nope")).toBeNull();
	expect(store.lastTurnState("nope")).toBeNull();
	// Discarding what is not there changes nothing.
	store.discardTurn("nope", "t");
});

it("checks a send request from the page: ids are uuids, the text is bounded", () => {
	const ok = {
		op: "send",
		chatId: "11111111-1111-4111-8111-111111111111",
		clientTurnId: "22222222-2222-4222-8222-222222222222",
		text: "hi",
		modelId: "local:anthropic:claude",
	};
	expect(parseChatsRequest(ok)).toMatchObject({ op: "send", text: "hi" });
	expect(parseChatsRequest({ ...ok, chatId: "chat" })).toBeNull();
	expect(parseChatsRequest({ ...ok, clientTurnId: "x" })).toBeNull();
	expect(parseChatsRequest({ ...ok, messageId: "x" })).toBeNull();
	expect(parseChatsRequest({ ...ok, text: "   " })).toBeNull();
	expect(parseChatsRequest({ ...ok, text: "a".repeat(200_001) })).toBeNull();
	expect(parseChatsRequest({ ...ok, modelId: "" })).toBeNull();
});
