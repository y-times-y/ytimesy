import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { answerChatsRequest, parseChatsRequest } from "./chat-requests.ts";
import { ChatStore } from "./store.ts";

let dir: string;
let store: ChatStore | null = null;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-rename-req-"));
});
afterEach(() => {
	try {
		store?.close();
	} catch {
		// Already closed.
	}
	store = null;
	fs.rmSync(dir, { recursive: true, force: true });
});

it("takes a rename request with an id and a string title, nothing else", () => {
	expect(
		parseChatsRequest({ op: "rename", chatId: "abc", title: "New" }),
	).toEqual({ op: "rename", chatId: "abc", title: "New" });
	expect(
		parseChatsRequest({ op: "rename", chatId: "", title: "x" }),
	).toBeNull();
	expect(parseChatsRequest({ op: "rename", chatId: "abc" })).toBeNull();
	expect(
		parseChatsRequest({ op: "rename", chatId: "abc", title: 4 }),
	).toBeNull();
});

it("renames through the store and answers the saved title, or null", () => {
	store = ChatStore.open(dir, crypto.randomBytes(32));
	store.importStubs([
		{
			chatId: "chat-1",
			sessionKey: "k",
			title: "Fix",
			source: "Claude Code",
			folder: "/work/app",
			originalUpdatedAt: 1,
		},
	]);
	const ask = (title: string) =>
		answerChatsRequest(store, { op: "rename", chatId: "chat-1", title });
	expect(ask(" Better ")).toBe("Better");
	expect(ask("  ")).toBeNull();
	expect(
		answerChatsRequest(null, { op: "rename", chatId: "c", title: "x" }),
	).toBeNull();
});
