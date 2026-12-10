import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import { createLocalHooks } from "./local-turn-session.ts";
import { ChatStore } from "./store.ts";

/**
 * A message another device sends after this app restarted continues the
 * chat on the route its last turn ran on: the route is kept in the store, not
 * only in the launch's memory (local-send.ts declines `route-changed` when it
 * is unknown).
 */
let dir: string;
let store: ChatStore;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-route-"));
	store = ChatStore.open(dir, Buffer.alloc(32, 5));
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

it("a fresh launch knows the route the chat's last turn ran on", () => {
	store.receiveTurn({
		chatId: "c1",
		turnId: "t1",
		epoch: "old-launch",
		fromId: "u1",
		items: [
			{ kind: "userMessage", id: "u1", text: "hi" } as unknown as SessionItem,
		],
		messages: [{ role: "user", content: "hi" }],
		messagesFrom: 0,
	});
	store.setChatMeta("c1", {
		route: { modelId: "claude-sonnet-5-5", revision: "rev-1" },
	});
	const next = createLocalHooks({
		store,
		epoch: "new-launch",
		userId: "user-1",
		verify: false,
	});
	expect(next.send?.lastRoute("c1")).toEqual({
		modelId: "claude-sonnet-5-5",
		revision: "rev-1",
	});
	expect(next.send?.lastRoute("other")).toBeUndefined();
});

it("keeps what else the chat remembers when the route is saved", () => {
	store.receiveTurn({
		chatId: "c1",
		turnId: "t1",
		epoch: "e",
		fromId: "u1",
		items: [
			{ kind: "userMessage", id: "u1", text: "hi" } as unknown as SessionItem,
		],
		messages: [{ role: "user", content: "hi" }],
		messagesFrom: 0,
	});
	store.setChatMeta("c1", { folder: "/work" });
	store.setChatMeta("c1", { route: { modelId: "m", revision: "r" } });
	expect(store.chatInfo("c1")?.meta).toEqual({
		folder: "/work",
		route: { modelId: "m", revision: "r" },
	});
});
