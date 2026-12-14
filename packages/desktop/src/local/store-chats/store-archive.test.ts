import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { listChats } from "./chat-reads.ts";
import { ChatStore } from "./store.ts";

// Archive on a chat this computer holds (the app's row action, store.hideChat):
// it leaves the lists and stays in the store, and Undo brings it back. It was a
// silent no-op for every chat but an untouched import.

let dir: string;
const KEY = crypto.randomBytes(32);
const opened: ChatStore[] = [];
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-archive-"));
});
afterEach(() => {
	for (const store of opened.splice(0)) {
		try {
			store.close();
		} catch {
			// Already closed.
		}
	}
	fs.rmSync(dir, { recursive: true, force: true });
});
const openStore = () => {
	const store = ChatStore.open(dir, KEY);
	opened.push(store);
	return store;
};

function ranHere(store: ChatStore) {
	const chatId = crypto.randomUUID();
	const first = { kind: "userMessage", id: "u1", text: "Add the health route" };
	store.receiveTurn({
		chatId,
		turnId: "t1",
		epoch: "e",
		fromId: first.id,
		items: [first] as never,
		messages: [{ role: "user", content: first.text }],
		messagesFrom: 0,
	});
	store.finalizeTurn({
		chatId,
		turnId: "t1",
		state: "completed",
		fromId: first.id,
		items: [first, { kind: "agentMessage", id: "a1", text: "Done." }] as never,
	});
	return chatId;
}
const listed = (store: ChatStore) => {
	const list = listChats(store);
	return list.available ? list.chats.map((chat) => chat.id) : [];
};

it("archives a chat that ran here, in a project, and brings it back", () => {
	const store = openStore();
	const chatId = ranHere(store);
	store.setChatMeta(chatId, {
		folder: "/work/api",
		localOnly: true,
		projectId: "local-p1",
		route: { modelId: "local/anthropic/claude", revision: "r" },
	});
	expect(listed(store)).toContain(chatId);
	expect(store.hideChat(chatId, true)).toBe(true);
	expect(listed(store)).not.toContain(chatId);
	expect(store.chatInfo(chatId)).not.toBeNull();
	expect(store.hideChat(chatId, false)).toBe(true);
	expect(listed(store)).toContain(chatId);
});

it("archives a chat with no meta at all", () => {
	const store = openStore();
	const chatId = ranHere(store);
	expect(store.hideChat(chatId, true)).toBe(true);
	expect(listed(store)).not.toContain(chatId);
});

it("does not archive here a chat moved to the cloud (the cloud holds it), nor one that is not here", () => {
	const store = openStore();
	const chatId = ranHere(store);
	store.setChatMeta(chatId, { movedToCloud: true, projectId: "p1" });
	expect(store.hideChat(chatId, true)).toBe(false);
	expect(store.hideChat(crypto.randomUUID(), true)).toBe(false);
});
