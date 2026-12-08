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
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-bulkimport-"));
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
const B = "22222222-2222-4222-8222-222222222222";
const item = (id: string, kind: string, text: string) =>
	({ kind, id, text }) as unknown as SessionItem;
const stub = (over: Record<string, unknown> = {}) => ({
	chatId: A,
	sessionKey: "abc",
	title: "Fix the redirect",
	source: "Claude Code",
	folder: "/work/app",
	originalUpdatedAt: 1_700_000_000_000,
	...over,
});
const history = (over: Record<string, unknown> = {}) => ({
	chatId: A,
	turnId: "turn-1",
	items: [
		item("imp-0-header", "notice", "Imported from Claude Code. 2 messages."),
		item("i1", "userMessage", "Q"),
		item("i2", "agentMessage", "A"),
	],
	messages: [{ role: "user", content: "Q" }],
	title: "Fix the redirect, in full",
	...over,
});

it("lists a session as a marked, idle chat with its title and time, before any history is read", () => {
	const store = openStore();
	expect(
		store.importStubs([stub(), stub({ chatId: B, sessionKey: "def" })]),
	).toBe(2);
	const info = store.chatInfo(A);
	expect(info?.title).toBe("Fix the redirect");
	expect(info?.state).toBe("idle");
	expect(info?.fromStart).toBe(true);
	expect(info?.meta).toMatchObject({
		importedFrom: "Claude Code",
		folder: "/work/app",
		bulkImport: {
			key: "abc",
			originalUpdatedAt: 1_700_000_000_000,
			history: "pending",
		},
	});
	// One line says the history is on its way.
	expect(store.items(A)).toHaveLength(1);
	expect(
		store.importStates([A, B, "33333333-3333-4333-8333-333333333333"]),
	).toEqual({
		[A]: "pending",
		[B]: "pending",
	});
});

it("never lists the same session twice, and a retry changes nothing", () => {
	const store = openStore();
	expect(store.importStubs([stub()])).toBe(1);
	expect(store.importStubs([stub()])).toBe(0);
	store.hydrateImport(history());
	expect(store.importStubs([stub()])).toBe(0);
	expect(store.items(A)).toHaveLength(3);
});

it("fills the chat's history in place: the items, the model's messages, a finished turn", () => {
	const store = openStore();
	store.importStubs([stub()]);
	const before = store.chatInfo(A)?.itemsRev ?? 0;
	expect(store.hydrateImport(history())).toBe("written");
	expect(store.items(A).map((row) => (row.item as { id: string }).id)).toEqual([
		"imp-0-header",
		"i1",
		"i2",
	]);
	expect(store.messages(A)).toHaveLength(1);
	const info = store.chatInfo(A);
	expect(info?.state).toBe("idle");
	expect(info?.itemsRev).toBeGreaterThan(before);
	expect(info?.title).toBe("Fix the redirect, in full");
	expect(info?.meta?.bulkImport).toMatchObject({ key: "abc" });
	expect(info?.meta?.bulkImport?.history).toBeUndefined();
	expect(store.importStates([A])).toEqual({ [A]: "ready" });
});

it("fills a chat once: a second fill, or a fill for a chat that is not listed, does nothing", () => {
	const store = openStore();
	store.importStubs([stub()]);
	expect(store.hydrateImport(history())).toBe("written");
	expect(store.hydrateImport(history({ turnId: "turn-2" }))).toBe("exists");
	expect(store.items(A)).toHaveLength(3);
	expect(store.hydrateImport(history({ chatId: B }))).toBe("absent");
	expect(store.chatInfo(B)).toBeNull();
});

it("marks a session whose original cannot be read, and fills it later when it can", () => {
	const store = openStore();
	store.importStubs([stub()]);
	store.markImportMissing(A);
	expect(store.importStates([A])).toEqual({ [A]: "missing" });
	const items = store.items(A);
	expect(items).toHaveLength(1);
	expect(JSON.stringify(items[0]?.item)).toContain("could not be read");
	expect(store.hydrateImport(history())).toBe("written");
	expect(store.items(A)).toHaveLength(3);
	expect(store.importStates([A])).toEqual({ [A]: "ready" });
});

it("keeps nothing of an imported chat in memory once it is written (hundreds of histories must not stay resident)", () => {
	const store = openStore();
	store.importStubs([stub()]);
	store.hydrateImport(history());
	const caches = store as unknown as {
		refs: Map<string, unknown>;
		itemHashes: Map<string, unknown>;
		messageHashes: Map<string, unknown>;
	};
	expect(caches.refs.has(A)).toBe(false);
	expect(caches.itemHashes.has(A)).toBe(false);
	expect(caches.messageHashes.has(A)).toBe(false);
	// And the chat is still whole when read back.
	expect(store.items(A)).toHaveLength(3);
});

it("treats a chat the earlier whole-session import wrote as ready", () => {
	const store = openStore();
	store.importHistory({
		chatId: B,
		turnId: "t",
		items: [item("x", "notice", "Imported")],
		messages: [],
		title: "Old",
		source: "Codex",
		folder: "/w",
	});
	store.setChatMeta(B, { bulkImport: { key: "k", originalUpdatedAt: 1 } });
	expect(store.importStates([B])).toEqual({ [B]: "ready" });
});

it("lists the model a session's source named, and nothing when it named none", () => {
	const store = openStore();
	store.importStubs([stub(), stub({ chatId: B, sessionKey: "def" })]);
	store.hydrateImport(history({ model: "claude-sonnet-4-5" }));
	store.hydrateImport(history({ chatId: B, turnId: "turn-2" }));
	const rows = listChats(store);
	if (!rows.available) throw new Error("store off");
	expect(rows.chats.find((chat) => chat.id === A)?.model).toBe(
		"claude-sonnet-4-5",
	);
	expect(rows.chats.find((chat) => chat.id === B)).not.toHaveProperty("model");
});
