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
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-bulkimport-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const item = (id: string, kind: string, text: string) =>
	({ kind, id, text }) as unknown as SessionItem;
const session = (over: Record<string, unknown> = {}) => ({
	chatId: "11111111-1111-4111-8111-111111111111",
	turnId: "turn-1",
	sessionKey: "abc",
	items: [
		item("i0", "notice", "Imported from Claude Code. 2 messages."),
		item("i1", "userMessage", "Q"),
		item("i2", "agentMessage", "A"),
	],
	messages: [{ role: "user", content: "Q" }],
	title: "Fix the redirect",
	source: "Claude Code",
	folder: "/work/app",
	originalUpdatedAt: 1_700_000_000_000,
	...over,
});

it("brings a session in as a marked, idle chat with its original title and time", () => {
	const store = ChatStore.open(dir, KEY);
	expect(store.importSession(session())).toBe("written");
	const info = store.chatInfo("11111111-1111-4111-8111-111111111111");
	expect(info?.title).toBe("Fix the redirect");
	expect(info?.meta).toMatchObject({
		importedFrom: "Claude Code",
		folder: "/work/app",
		bulkImport: { key: "abc", originalUpdatedAt: 1_700_000_000_000 },
	});
});

it("never imports the same session twice, and a retry changes nothing", () => {
	const store = ChatStore.open(dir, KEY);
	expect(store.importSession(session())).toBe("written");
	expect(store.importSession(session({ turnId: "turn-2" }))).toBe("exists");
	expect(store.items("11111111-1111-4111-8111-111111111111")).toHaveLength(3);
});

it("says which chats already exist", () => {
	const store = ChatStore.open(dir, KEY);
	store.importSession(session());
	expect(
		store.existingChats([
			"11111111-1111-4111-8111-111111111111",
			"22222222-2222-4222-8222-222222222222",
		]),
	).toEqual(new Set(["11111111-1111-4111-8111-111111111111"]));
});
