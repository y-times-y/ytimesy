import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { answerChatsRequest, parseChatsRequest } from "./chat-requests.ts";
import { ChatStore } from "./store.ts";

let dir: string;
const KEY = crypto.randomBytes(32);
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-hide-req-"));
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

it("takes a hide request with an id and a flag, nothing else", () => {
	expect(
		parseChatsRequest({ op: "hide", chatId: "abc", hidden: true }),
	).toEqual({ op: "hide", chatId: "abc", hidden: true });
	expect(parseChatsRequest({ op: "hide", chatId: "abc" })).toEqual({
		op: "hide",
		chatId: "abc",
		hidden: true,
	});
	expect(parseChatsRequest({ op: "hide", chatId: "" })).toBeNull();
	expect(parseChatsRequest({ op: "hide", chatId: "a".repeat(201) })).toBeNull();
	expect(
		parseChatsRequest({ op: "hide", chatId: "abc", hidden: "yes" }),
	).toEqual({ op: "hide", chatId: "abc", hidden: true });
});

it("hides and brings back through the store, and says false without a store", () => {
	const store = openStore();
	store.importStubs([
		{
			chatId: "chat-1",
			sessionKey: "key-1",
			title: "Fix",
			source: "Claude Code",
			folder: "/work/app",
			originalUpdatedAt: 1,
		},
	]);
	const hide = (hidden: boolean) =>
		answerChatsRequest(store, { op: "hide", chatId: "chat-1", hidden });
	expect(hide(true)).toBe(true);
	const listed = answerChatsRequest(store, { op: "list" }) as unknown as {
		chats: unknown[];
	};
	expect(listed.chats).toEqual([]);
	expect(hide(false)).toBe(true);
	expect(
		(
			answerChatsRequest(store, { op: "list" }) as unknown as {
				chats: unknown[];
			}
		).chats,
	).toHaveLength(1);
	expect(
		answerChatsRequest(null, { op: "hide", chatId: "chat-1", hidden: true }),
	).toBe(false);
});
