import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { listChats } from "./chat-reads.ts";
import { ChatStore } from "./store.ts";

let dir: string;
const KEY = crypto.randomBytes(32);
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-hide-"));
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

const stub = (chatId: string, sessionKey = `key-${chatId}`) => ({
	chatId,
	sessionKey,
	title: "Fix the login",
	source: "Claude Code",
	folder: "/work/app",
	originalUpdatedAt: 1_000,
});

function listed(store: ChatStore) {
	const answer = listChats(store);
	return answer.available ? answer.chats.map((chat) => chat.id).sort() : [];
}

it("hides an imported chat nobody has continued: it leaves the list and stays on this computer", () => {
	const store = openStore();
	store.importStubs([stub("a"), stub("b")]);
	expect(listed(store)).toEqual(["a", "b"]);
	expect(store.hideChat("a", true)).toBe(true);
	expect(listed(store)).toEqual(["b"]);
	// Kept, not deleted: the importer sees it as already here and never brings it again.
	expect(store.importStates(["a"])).toEqual({ a: "pending" });
	expect(store.importStubs([stub("a")])).toBe(0);
	expect(listed(store)).toEqual(["b"]);
});

it("brings a hidden chat back on undo", () => {
	const store = openStore();
	store.importStubs([stub("a")]);
	store.hideChat("a", true);
	expect(store.hideChat("a", false)).toBe(true);
	expect(listed(store)).toEqual(["a"]);
});

it("archives a continued import too; refuses one moved to the cloud and one not here", () => {
	const store = openStore();
	store.importStubs([stub("a"), stub("b")]);
	store.setChatMeta("a", { route: { modelId: "m", revision: "r" } });
	expect(store.hideChat("a", true)).toBe(true);
	store.setChatMeta("b", { movedToCloud: true });
	expect(store.hideChat("b", true)).toBe(false);
	expect(store.hideChat("missing", true)).toBe(false);
	expect(listed(store)).toEqual(["b"]);
});

it("keeps the choice across a restart", () => {
	const first = openStore();
	first.importStubs([stub("a")]);
	first.hideChat("a", true);
	first.close();
	const again = openStore();
	expect(listed(again)).toEqual([]);
});
