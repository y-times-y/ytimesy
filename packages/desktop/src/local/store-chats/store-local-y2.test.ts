import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import { listChats, readPage } from "./chat-reads.ts";
import { ChatStore } from "./store.ts";

let dir: string;
let store: ChatStore;
const KEY = crypto.randomBytes(32);
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-localy2-"));
	store = ChatStore.open(dir, KEY);
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

function chat(chatId: string, meta: { folder?: string; projectId?: string }) {
	const item = {
		kind: "userMessage",
		id: "u0",
		text: "hello",
	} as unknown as SessionItem;
	store.receiveTurn({
		chatId,
		turnId: "t0",
		epoch: "e1",
		fromId: "u0",
		items: [item],
		messages: [{ role: "user", content: "x" }],
		messagesFrom: 0,
	});
	store.setChatMeta(chatId, meta);
}

const listed = () => {
	const list = listChats(store);
	if (!("chats" in list)) throw new Error("the chat list is unavailable");
	return new Map(list.chats.map((entry) => [entry.id, entry]));
};

it("tells which project a Y2 chat id belongs to, only while the project has its Y2", () => {
	const project = store.addLocalProject("/work/shop-app");
	expect(store.localY2Project(project.y2ChatId)?.id).toBe(project.id);
	expect(store.localY2Project("not-a-y2-chat")).toBeNull();
	store.setLocalProjectY2(project.id, false);
	expect(store.localY2Project(project.y2ChatId)).toBeNull();
	store.setLocalProjectY2(project.id, true);
	store.removeLocalProject(project.id);
	expect(store.localY2Project(project.y2ChatId)).toBeNull();
});

it("lists the project's Y2 as a chat of its own before its first message, marked as the Super agent", () => {
	const project = store.addLocalProject("/work/shop-app");
	expect(listed().get(project.y2ChatId)).toMatchObject({
		id: project.y2ChatId,
		title: "shop-app",
		projectId: project.id,
		folder: "/work/shop-app",
		role: "y2",
		localOnly: true,
		complete: true,
		state: "idle",
	});
});

it("marks the Y2's own chat row once it has run, and lists it once", () => {
	const project = store.addLocalProject("/work/shop-app");
	chat(project.y2ChatId, { folder: "/work/shop-app" });
	const all = listChats(store);
	if (!("chats" in all)) throw new Error("unavailable");
	const rows = all.chats.filter((entry) => entry.id === project.y2ChatId);
	expect(rows).toHaveLength(1);
	expect(rows[0]).toMatchObject({ role: "y2", projectId: project.id });
});

it("lists no Y2 for a project that has none, and never marks another chat", () => {
	const project = store.addLocalProject("/work/shop-app");
	chat("c-in", { folder: "/work/shop-app" });
	store.setLocalProjectY2(project.id, false);
	const entries = listed();
	expect(entries.has(project.y2ChatId)).toBe(false);
	expect(entries.get("c-in")?.role).toBeUndefined();
});

it("opens the Y2 before its first message as an empty chat of this computer, not as a miss", () => {
	const project = store.addLocalProject("/work/shop-app");
	expect(readPage(store, { chatId: project.y2ChatId })).toMatchObject({
		local: true,
		chatId: project.y2ChatId,
		items: [],
		hasOlderItems: false,
		pageFound: true,
		turnStatus: "idle",
		folder: "/work/shop-app",
	});
	expect(readPage(store, { chatId: "unknown" })).toMatchObject({
		local: false,
	});
});

it("a project made by a chat's first message has no Super agent until asked for, so the chat is its only entry", () => {
	const project = store.addLocalProject("/work/shop-app", { y2: false });
	expect(project.y2).toBe(false);
	expect(listed().has(project.y2ChatId)).toBe(false);
	// The folder is the project either way: asking again finds it, and the Y2 can be switched on.
	expect(store.addLocalProject("/work/shop-app").id).toBe(project.id);
	expect(store.localProjects().find((p) => p.id === project.id)?.y2).toBe(
		false,
	);
	store.setLocalProjectY2(project.id, true);
	expect(listed().has(project.y2ChatId)).toBe(true);
});
