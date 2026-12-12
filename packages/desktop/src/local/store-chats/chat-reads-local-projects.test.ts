import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import { listChats } from "./chat-reads.ts";
import { ChatStore } from "./store.ts";

let dir: string;
let store: ChatStore;
const KEY = crypto.randomBytes(32);
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-readsproj-"));
	store = ChatStore.open(dir, KEY);
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

function chat(
	chatId: string,
	meta: { folder?: string; projectId?: string; localOnly?: boolean },
) {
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

it("lists a chat under the local project of its folder", () => {
	const project = store.addLocalProject("/work/shop-app");
	chat("c-in", { folder: "/work/shop-app" });
	chat("c-out", { folder: "/work/elsewhere" });
	chat("c-none", {});
	const entries = listed();
	expect(entries.get("c-in")?.projectId).toBe(project.id);
	expect(entries.get("c-out")?.projectId).toBeUndefined();
	expect(entries.get("c-none")?.projectId).toBeUndefined();
});

it("never moves a chat the server lists under a project of its own", () => {
	store.addLocalProject("/work/shop-app");
	chat("c-cloud", { folder: "/work/shop-app", projectId: "server-project" });
	expect(listed().get("c-cloud")?.projectId).toBe("server-project");
});

it("lists a chat that ran here alone under its folder's project, not the server project its empty draft row was listed under", () => {
	const project = store.addLocalProject("/work/shop-app");
	chat("c-local", {
		folder: "/work/shop-app",
		projectId: "server-project",
		localOnly: true,
	});
	expect(listed().get("c-local")?.projectId).toBe(project.id);
	// With no project of this computer for its folder, the server's stays.
	chat("c-else", {
		folder: "/work/elsewhere",
		projectId: "server-project",
		localOnly: true,
	});
	expect(listed().get("c-else")?.projectId).toBe("server-project");
});

it("lists nothing under a project that was removed", () => {
	const project = store.addLocalProject("/work/shop-app");
	chat("c-in", { folder: "/work/shop-app" });
	store.removeLocalProject(project.id);
	expect(listed().get("c-in")?.projectId).toBeUndefined();
});
