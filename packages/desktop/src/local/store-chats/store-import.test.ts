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
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-chatimport-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const item = (id: string, kind: string, text: string) =>
	({ kind, id, text }) as unknown as SessionItem;

const imported = {
	chatId: "chat-1",
	turnId: "import-turn-1",
	items: [
		item("imp-0", "notice", "Imported from Claude Code. 2 messages."),
		item("imp-1", "userMessage", "IMPORTED-QUESTION"),
		item("imp-2", "agentMessage", "IMPORTED-ANSWER"),
	],
	messages: [
		{ role: "user", content: "IMPORTED-QUESTION" },
		{ role: "assistant", content: "IMPORTED-ANSWER" },
	],
	title: "Fix the login redirect",
	source: "claude",
	folder: "/work/app",
};

it("brings a session in as an idle, whole chat with its history and title", () => {
	const store = ChatStore.open(dir, KEY);
	store.importHistory(imported);
	expect(store.items("chat-1").map((entry) => entry.item.id)).toEqual([
		"imp-0",
		"imp-1",
		"imp-2",
	]);
	expect(store.messages("chat-1").map((entry) => entry.message)).toEqual(
		imported.messages,
	);
	expect(store.sendState("chat-1")).toEqual({
		state: "idle",
		incomplete: false,
	});
	expect(store.lastTurnState("chat-1")).toBe("completed");
	const info = store.chatInfo("chat-1");
	expect(info).toMatchObject({
		fromStart: true,
		title: "Fix the login redirect",
		itemCount: 3,
	});
	expect(info?.meta).toMatchObject({
		importedFrom: "claude",
		folder: "/work/app",
	});
	store.close();
});

it("keeps the history on the computer: the file holds no readable content", () => {
	const store = ChatStore.open(dir, KEY);
	store.importHistory(imported);
	store.close();
	for (const name of fs.readdirSync(dir)) {
		const file = path.join(dir, name);
		if (!fs.statSync(file).isFile()) continue;
		expect(fs.readFileSync(file).includes("IMPORTED-QUESTION")).toBe(false);
	}
});

it("continues in the same thread: the next turn adds to the imported items and messages", () => {
	const store = ChatStore.open(dir, KEY);
	store.importHistory(imported);
	store.receiveTurn({
		chatId: "chat-1",
		turnId: "t2",
		epoch: "e1",
		fromId: "u2",
		items: [item("u2", "userMessage", "NEXT")],
		messages: [...imported.messages, { role: "user", content: "NEXT" }],
		messagesFrom: 0,
	});
	expect(store.items("chat-1").map((entry) => entry.item.id)).toEqual([
		"imp-0",
		"imp-1",
		"imp-2",
		"u2",
	]);
	expect(store.messages("chat-1")).toHaveLength(3);
	// Still the whole chat from its first item.
	expect(store.chatInfo("chat-1")?.fromStart).toBe(true);
	store.close();
});

it("refuses to import into a chat that already has history", () => {
	const store = ChatStore.open(dir, KEY);
	store.importHistory(imported);
	expect(() => store.importHistory(imported)).toThrow("already has history");
	store.close();
});
