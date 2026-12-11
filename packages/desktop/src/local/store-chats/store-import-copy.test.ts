import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import { ChatStore } from "./store.ts";

let dir: string;
const KEY = crypto.randomBytes(32);
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-importcopy-"));
});
// An open database file cannot be removed on Windows: close every store first.
const opened: ChatStore[] = [];
const openStore = () => {
	const store = ChatStore.open(dir, KEY);
	opened.push(store);
	return store;
};
afterEach(() => {
	for (const store of opened.splice(0)) {
		try {
			store.close();
		} catch {
			// Already closed by the test.
		}
	}
	fs.rmSync(dir, { recursive: true, force: true });
});

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const item = (id: string, kind: string, text: string) =>
	({ kind, id, text }) as unknown as SessionItem;
const stub = {
	chatId: A,
	sessionKey: "abc",
	title: "Fix the redirect",
	source: "Claude Code",
	folder: "/work/app",
	originalUpdatedAt: 1000,
};
const fill = (chatId: string, turns: number, updated: number) => ({
	chatId,
	turnId: `t-${chatId.slice(0, 2)}-${updated}`,
	items: [
		item("imp-0-header", "notice", "From Claude Code."),
		...Array.from({ length: turns }, (_, i) =>
			item(`i${i}`, i % 2 ? "agentMessage" : "userMessage", `m${i}`),
		),
	],
	messages: Array.from({ length: turns }, (_, i) => ({
		role: i % 2 ? "assistant" : "user",
		content: `m${i}`,
	})),
	title: "Fix the redirect",
	originalUpdatedAt: updated,
});
const copyOf = (chatId: string, turns: number, updated: number) => ({
	...fill(chatId, turns, updated),
	sessionKey: "abc",
	source: "Claude Code",
	folder: "/work/app",
});
const say = (store: ChatStore, chatId: string) =>
	store.receiveTurn({
		chatId,
		turnId: `mine-${chatId.slice(0, 2)}`,
		epoch: "device-1",
		fromId: "u-mine",
		items: [item("u-mine", "userMessage", "my own message")],
		messages: [{ role: "user", content: "my own message" }],
		messagesFrom: 1,
	});

/** The session's own chat, imported and then continued here. */
function continuedChat() {
	const store = openStore();
	store.importStubs([stub]);
	store.hydrateImport(fill(A, 2, 1000));
	say(store, A);
	return store;
}

it("makes a second chat with the original's whole history and leaves the first as it was", () => {
	const store = continuedChat();
	const itemsBefore = JSON.stringify(store.items(A));
	const messagesBefore = JSON.stringify(store.messages(A));
	const infoBefore = JSON.stringify(store.chatInfo(A));

	expect(store.importCopy(copyOf(B, 6, 2000))).toBe("written");

	expect(store.items(B)).toHaveLength(7);
	expect(store.messages(B)).toHaveLength(6);
	const second = store.chatInfo(B);
	expect(second?.title).toBe("Fix the redirect");
	expect(second?.state).toBe("idle");
	expect(second?.fromStart).toBe(true);
	expect(second?.meta).toMatchObject({
		importedFrom: "Claude Code",
		folder: "/work/app",
		bulkImport: { key: "abc", originalUpdatedAt: 2000, copy: true },
	});
	expect(second?.meta?.bulkImport).not.toHaveProperty("history");

	expect(JSON.stringify(store.items(A))).toBe(itemsBefore);
	expect(JSON.stringify(store.messages(A))).toBe(messagesBefore);
	expect(JSON.stringify(store.chatInfo(A))).toBe(infoBefore);
});

it("never writes over a chat that is already there", () => {
	const store = continuedChat();
	const before = JSON.stringify(store.items(A));
	expect(store.importCopy(copyOf(A, 6, 2000))).toBe("exists");
	expect(JSON.stringify(store.items(A))).toBe(before);
	expect(store.chatInfo(A)?.meta?.bulkImport).not.toHaveProperty("copy");
});

it("reports the second chat as untouched until something is said to it here", () => {
	const store = continuedChat();
	store.importCopy(copyOf(B, 6, 2000));
	expect(store.importCopies()).toEqual({
		abc: {
			chatId: B,
			state: "ready",
			originalUpdatedAt: 2000,
			untouched: true,
		},
	});
	say(store, B);
	expect(store.importCopies().abc).toMatchObject({
		chatId: B,
		untouched: false,
	});
});

it("lists only second chats, the newest per session, and none that is hidden", () => {
	const store = continuedChat();
	// The session's own chat is not a second chat.
	expect(store.importCopies()).toEqual({});
	store.importCopy(copyOf(B, 6, 2000));
	store.importCopy(copyOf(C, 8, 3000));
	expect(store.importCopies().abc?.chatId).toBe(C);
	expect(store.hideImport(C, true)).toBe(true);
	expect(store.importCopies().abc?.chatId).toBe(B);
	expect(store.hideImport(B, true)).toBe(true);
	expect(store.importCopies()).toEqual({});
});

it("refreshes an untouched second chat in place like any imported chat", () => {
	const store = continuedChat();
	store.importCopy(copyOf(B, 6, 2000));
	expect(store.refreshImport(fill(B, 8, 3000))).toBe("written");
	expect(store.items(B)).toHaveLength(9);
	expect(store.importCopies().abc).toMatchObject({
		chatId: B,
		originalUpdatedAt: 3000,
		untouched: true,
	});
	expect(store.chatInfo(B)?.meta?.bulkImport?.copy).toBe(true);
});

it("keeps both chats across a restart of the store", () => {
	const store = continuedChat();
	const firstBefore = JSON.stringify(store.items(A));
	store.importCopy(copyOf(B, 6, 2000));
	store.close();
	const again = openStore();
	expect(JSON.stringify(again.items(A))).toBe(firstBefore);
	expect(again.items(B)).toHaveLength(7);
	expect(again.importCopies().abc?.chatId).toBe(B);
	expect(again.importStates([A, B])).toEqual({ [A]: "ready", [B]: "ready" });
});
