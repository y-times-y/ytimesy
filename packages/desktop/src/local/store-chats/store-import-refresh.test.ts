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
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-importrefresh-"));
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
const fill = (turns: number, updated: number) => ({
	chatId: A,
	turnId: `t-${updated}`,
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

function readyChat() {
	const store = openStore();
	store.importStubs([stub]);
	store.hydrateImport(fill(2, 1000));
	return store;
}

it("reports where an import stands, when the original was last active, and whether it is untouched", () => {
	const store = openStore();
	store.importStubs([stub]);
	expect(store.importSyncInfo([A, "nope"])).toEqual({
		[A]: { state: "pending", originalUpdatedAt: 1000, untouched: true },
	});
	store.hydrateImport(fill(2, 1000));
	expect(store.importSyncInfo([A])[A]).toMatchObject({
		state: "ready",
		untouched: true,
	});
});

it("writes new events into an untouched chat in place, keeping its id and moving its time", () => {
	const store = readyChat();
	expect(store.items(A)).toHaveLength(3);
	expect(store.refreshImport(fill(4, 2000))).toBe("written");
	expect(store.items(A)).toHaveLength(5);
	expect(store.importSyncInfo([A])[A]).toMatchObject({
		state: "ready",
		originalUpdatedAt: 2000,
		untouched: true,
	});
	expect(store.chatInfo(A)?.id).toBe(A);
	expect(store.chatInfo(A)?.meta?.importedFrom).toBe("Claude Code");
});

it("does nothing when the original is not newer than the copy", () => {
	const store = readyChat();
	expect(store.refreshImport(fill(4, 1000))).toBe("unchanged");
	expect(store.items(A)).toHaveLength(3);
});

it("leaves a chat alone once the person continued it here", () => {
	const store = readyChat();
	store.receiveTurn({
		chatId: A,
		turnId: "mine",
		epoch: "device-1",
		fromId: "u-mine",
		items: [item("u-mine", "userMessage", "my own message")],
		messages: [{ role: "user", content: "my own message" }],
		messagesFrom: 1,
	});
	expect(store.importSyncInfo([A])[A]?.untouched).toBe(false);
	const before = store.items(A).length;
	expect(store.refreshImport(fill(6, 3000))).toBe("continued");
	expect(store.items(A)).toHaveLength(before);
	expect(store.importSyncInfo([A])[A]?.originalUpdatedAt).toBe(1000);
});

it("answers absent for a chat that is not here, and leaves a still-loading chat to its own read", () => {
	const store = openStore();
	expect(store.refreshImport(fill(2, 5000))).toBe("absent");
	store.importStubs([stub]);
	expect(store.refreshImport(fill(2, 5000))).toBe("unchanged");
	expect(store.importStates([A])).toEqual({ [A]: "pending" });
});
