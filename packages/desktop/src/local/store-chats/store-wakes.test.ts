import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { LocalWake } from "../../../../../src/server/jobs/local-chat-wakes.ts";
import { createChatsCall } from "../chats-bridge.ts";
import { parseChatsRequest } from "./chat-requests.ts";
import { createLocalHooks } from "./local-turn-session.ts";
import { ChatStore } from "./store.ts";

const CHAT = "22222222-2222-4222-8222-222222222222";
const key = Buffer.alloc(32, 9);
let dir: string;
let store: ChatStore;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-wakes-"));
	store = ChatStore.open(dir, key);
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

const wake = {
	id: "w1",
	chatId: CHAT,
	reason: "the secret launch",
} as LocalWake;

it("keeps a wake over a restart, sealed, and rewrites it in place", () => {
	store.wakeSave(wake);
	store.wakeSave({ ...wake, fires: 1 });
	store.close();
	const files = fs
		.readdirSync(dir)
		.map((name) => path.join(dir, name))
		.filter((file) => fs.statSync(file).isFile());
	for (const file of files)
		expect(fs.readFileSync(file).includes("secret launch")).toBe(false);
	store = ChatStore.open(dir, key);
	expect(store.wakes()).toEqual([{ ...wake, fires: 1 }]);
	store.wakeRemove("w1");
	expect(store.wakes()).toEqual([]);
});

it("an archived chat no longer waits", () => {
	const hooks = createLocalHooks({
		store,
		epoch: "launch-1",
		userId: "user-1",
		contentFree: true,
		localOnly: true,
	});
	store.receiveTurn({
		chatId: CHAT,
		turnId: "t1",
		fromId: null,
		items: [],
		messages: [],
		epoch: "launch-1",
		modelId: "m",
	} as never);
	expect(hooks.send?.wakes?.live(CHAT)).toBe(true);
	expect(hooks.send?.wakes?.recentChats()).toEqual([CHAT]);
	store.hideChat(CHAT, true);
	expect(hooks.send?.wakes?.live(CHAT)).toBe(false);
	expect(hooks.send?.wakes?.recentChats()).toEqual([]);
});

it("the page asks by chat, and hears nothing waits when no runner is there", async () => {
	expect(
		parseChatsRequest({ op: "wakes", chatId: CHAT, cancel: "w1", more: 1 }),
	).toEqual({ op: "wakes", chatId: CHAT, cancel: "w1" });
	expect(parseChatsRequest({ op: "wakes" })).toBeNull();
	const call = createChatsCall(() => null);
	expect(await call({ op: "wakes", chatId: CHAT })).toEqual([]);
});
