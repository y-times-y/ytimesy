import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import type { LocalHelperRecord } from "../../../../../src/server/jobs/local-helpers.ts";
import { listChats } from "./chat-reads.ts";
import { ChatStore } from "./store.ts";

let dir: string;
const KEY = crypto.randomBytes(32);
const opened: ChatStore[] = [];
const openStore = () => {
	const store = ChatStore.open(dir, KEY);
	opened.push(store);
	return store;
};
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-helpers-"));
});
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

const helper = (over: Partial<LocalHelperRecord> = {}): LocalHelperRecord => ({
	id: "h1",
	parentId: "lead",
	rootId: "lead",
	userId: "u1",
	projectId: "p1",
	title: "Count entries",
	role: "researcher",
	harness: "api" as never,
	listedModelId: "local/codex/gpt-test",
	prompt: "count them",
	placement: "shared",
	access: "read_only",
	budget: { steps: 40, minutes: 20, tokens: 1000 },
	fork: null,
	vm: null,
	taskState: "working",
	turnStatus: "running",
	steps: 0,
	createdAt: "2026-12-08T10:00:00.000Z",
	updatedAt: "2026-12-08T10:00:00.000Z",
	...over,
});

function chat(store: ChatStore, chatId: string, text: string) {
	store.receiveTurn({
		chatId,
		turnId: `t-${chatId}`,
		epoch: "e1",
		fromId: `u-${chatId}`,
		items: [
			{
				kind: "userMessage",
				id: `u-${chatId}`,
				text,
			} as unknown as SessionItem,
		],
		messages: [{ role: "user", content: text }],
		messagesFrom: 0,
	});
}

it("keeps a helper's record sealed, and reads it back with its lead's family", () => {
	const store = openStore();
	store.putHelper(helper());
	store.putHelper(helper({ id: "h2", createdAt: "2026-12-08T10:00:01.000Z" }));
	store.putHelper(helper({ id: "x", rootId: "other", parentId: "other" }));
	expect(store.getHelper("h1")?.title).toBe("Count entries");
	expect(store.helpersOfRoot("lead").map((entry) => entry.id)).toEqual([
		"h1",
		"h2",
	]);
	// The title is the person's: it is not in the file as plain text.
	store.close();
	const raw = fs.readFileSync(path.join(dir, "chats.db"));
	expect(raw.includes(Buffer.from("Count entries"))).toBe(false);
});

it("finds the helpers a closed app left running", () => {
	const store = openStore();
	store.putHelper(helper());
	store.putHelper(helper({ id: "h2", turnStatus: "idle", taskState: "done" }));
	expect(store.runningHelpers().map((entry) => entry.id)).toEqual(["h1"]);
	store.putHelper(helper({ turnStatus: "idle", taskState: "idle" }));
	expect(store.runningHelpers()).toEqual([]);
});

it("lists a helper apart from the chats: never as a thread of its own", () => {
	const store = openStore();
	chat(store, "lead", "Lead the work");
	chat(store, "h1", "count them");
	store.setChatMeta("lead", { folder: "/work/app" });
	store.putHelper(helper());
	const list = listChats(store);
	if (!("chats" in list)) throw new Error("no list");
	expect(list.chats.map((entry) => entry.id)).toEqual(["lead"]);
	expect(list.helpers).toEqual([
		expect.objectContaining({
			id: "h1",
			parentId: "lead",
			role: "researcher",
			taskState: "working",
			folder: "/work/app",
			interrupted: false,
		}),
	]);
});

it("lists no helpers for a store that has none", () => {
	const store = openStore();
	chat(store, "lead", "Lead the work");
	const list = listChats(store);
	if (!("chats" in list)) throw new Error("no list");
	expect(list.helpers).toBeUndefined();
});
