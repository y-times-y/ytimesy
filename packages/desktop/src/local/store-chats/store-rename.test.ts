import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import { listChats } from "./chat-reads.ts";
import { ChatStore } from "./store.ts";

let dir: string;
const KEY = crypto.randomBytes(32);
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-rename-"));
});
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
const fill = (updated: number, title = "Original title") => ({
	chatId: A,
	turnId: `t-${updated}`,
	items: [
		item("imp-0-header", "notice", "From Claude Code."),
		item("i0", "userMessage", "m0"),
		item("i1", "agentMessage", "m1"),
	],
	messages: [{ role: "user", content: "m0" }],
	title,
	originalUpdatedAt: updated,
});

it("renames a chat, trimmed, and lists the new title", () => {
	const store = openStore();
	store.importStubs([stub]);
	expect(store.renameChat(A, "  My   title ")).toBe("My title");
	expect(store.chatInfo(A)?.title).toBe("My title");
	const answer = listChats(store);
	expect(answer.available && answer.chats[0]?.title).toBe("My title");
});

it("keeps the old title for an empty one and refuses an unknown chat", () => {
	const store = openStore();
	store.importStubs([stub]);
	expect(store.renameChat(A, "   ")).toBeNull();
	expect(store.chatInfo(A)?.title).toBe("Fix the redirect");
	expect(store.renameChat("nope", "x")).toBeNull();
});

it("survives a relaunch", () => {
	const store = openStore();
	store.importStubs([stub]);
	store.renameChat(A, "Kept");
	store.close();
	expect(openStore().chatInfo(A)?.title).toBe("Kept");
});

it("never lets an import refresh or history read overwrite the person's title", () => {
	const store = openStore();
	store.importStubs([stub]);
	store.renameChat(A, "Mine");
	expect(store.hydrateImport(fill(1000))).toBe("written");
	expect(store.chatInfo(A)?.title).toBe("Mine");
	expect(store.refreshImport(fill(2000, "Newer upstream title"))).toBe(
		"written",
	);
	expect(store.chatInfo(A)?.title).toBe("Mine");
	expect(store.chatInfo(A)?.meta?.userTitle).toBe(true);
});

it("still follows the source's title when nobody renamed the chat", () => {
	const store = openStore();
	store.importStubs([stub]);
	store.hydrateImport(fill(1000));
	store.refreshImport(fill(2000, "Newer upstream title"));
	expect(store.chatInfo(A)?.title).toBe("Newer upstream title");
});
