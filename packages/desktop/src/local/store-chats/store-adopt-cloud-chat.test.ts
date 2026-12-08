import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import { listChats, readPage } from "./chat-reads.ts";
import { ChatStore } from "./store.ts";

/**
 * Move to computer for a local-only user (docs/design/local-only-chats.md, 4.6):
 * the cloud chat's items become this computer's own chat, whole, before the
 * server is asked to delete its copy.
 */
let dir: string;
let store: ChatStore;
const KEY = crypto.randomBytes(32);
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-adopt-cloud-"));
	store = ChatStore.open(dir, KEY);
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

const CHAT = "11111111-1111-4111-8111-111111111111";
const items = [
	{ kind: "userMessage", id: "u1", text: "fix the redirect" },
	{ kind: "agentMessage", id: "a1", text: "done", phase: "final_answer" },
	{ kind: "userMessage", id: "u2", text: "thanks" },
] as unknown as SessionItem[];

it("writes the cloud chat as this computer's own chat: same id, its items in order, its folder and branch, and it is a local-only chat", () => {
	expect(
		store.adoptCloudChat({
			chatId: CHAT,
			title: "Fix the redirect",
			folder: "/work/app",
			branch: "ytimesy/c1",
			items,
		}),
	).toBe(true);
	const listed = listChats(store);
	if (!listed.available) throw new Error("expected available");
	expect(listed.chats).toHaveLength(1);
	expect(listed.chats[0]).toMatchObject({
		id: CHAT,
		title: "Fix the redirect",
		folder: "/work/app",
		branch: "ytimesy/c1",
		localOnly: true,
		complete: true,
		state: "idle",
	});
	// Not the import's tag: it is an ordinary chat of this computer.
	expect(listed.chats[0]?.imported).toBeUndefined();
	const page = readPage(store, { chatId: CHAT });
	if (!page.local) throw new Error("expected a local read");
	expect(
		store.items(CHAT).map((row) => (row.item as { id: string }).id),
	).toEqual(["u1", "a1", "u2"]);
});

it("leaves a chat this computer already holds as it is, and says so", () => {
	store.adoptCloudChat({
		chatId: CHAT,
		title: "First",
		folder: "/work/app",
		branch: null,
		items: items.slice(0, 1),
	});
	expect(
		store.adoptCloudChat({
			chatId: CHAT,
			title: "Second",
			folder: "/work/app",
			branch: null,
			items,
		}),
	).toBe(false);
	expect(store.items(CHAT)).toHaveLength(1);
});

it("is all or nothing: a chat that cannot be written leaves no row behind", () => {
	const broken = [
		{ kind: "userMessage", id: "u1", text: "ok" },
		// Not an item the store can seal (a cycle).
		(() => {
			const cycle: Record<string, unknown> = { kind: "agentMessage", id: "a1" };
			cycle.self = cycle;
			return cycle;
		})(),
	] as unknown as SessionItem[];
	expect(() =>
		store.adoptCloudChat({
			chatId: CHAT,
			title: "Broken",
			folder: "/work/app",
			branch: null,
			items: broken,
		}),
	).toThrow();
	const listed = listChats(store);
	if (!listed.available) throw new Error("expected available");
	expect(listed.chats).toEqual([]);
});
