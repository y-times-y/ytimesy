import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import { localY2Source } from "./local-y2-source.ts";
import { ChatStore } from "./store.ts";

let dir: string;
let store: ChatStore;
const KEY = crypto.randomBytes(32);
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-y2src-"));
	store = ChatStore.open(dir, KEY);
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

const item = (kind: string, id: string, text: string) =>
	({ kind, id, text }) as unknown as SessionItem;

function chat(chatId: string, folder: string, request: string, reply?: string) {
	store.receiveTurn({
		chatId,
		turnId: `${chatId}-t0`,
		epoch: "e1",
		fromId: "u0",
		items: [
			item("userMessage", "u0", request),
			...(reply ? [item("agentMessage", "a0", reply)] : []),
		],
		messages: [{ role: "user", content: "x" }],
		messagesFrom: 0,
	});
	store.finalizeTurn({
		chatId,
		turnId: `${chatId}-t0`,
		state: "completed",
		fromId: "u0",
		items: [
			item("userMessage", "u0", request),
			...(reply ? [item("agentMessage", "a0", reply)] : []),
		],
	});
	store.setChatMeta(chatId, { folder, localOnly: true });
}

it("lists the project's threads with what was asked and answered, never the Y2 itself", () => {
	const project = store.addLocalProject("/work/shop-app");
	chat("c1", "/work/shop-app", "fix the cart", "Fixed it.");
	chat("c2", "/work/shop-app", "write docs");
	chat("c-other", "/work/elsewhere", "unrelated", "no");
	chat(project.y2ChatId, "/work/shop-app", "what is going on?", "Two threads.");
	const source = localY2Source(store, project.id);
	expect(source).not.toBeNull();
	const found = source?.threads() ?? [];
	expect(found.map((thread) => thread.id).sort()).toEqual(["c1", "c2"]);
	const c1 = found.find((thread) => thread.id === "c1");
	expect(c1).toMatchObject({
		lastRequest: "fix the cart",
		lastReply: "Fixed it.",
		state: "idle",
	});
	expect(found.find((thread) => thread.id === "c2")?.lastReply).toBeNull();
	expect(source?.projectName).toBe("shop-app");
	expect(source?.y2ChatId).toBe(project.y2ChatId);
});

it("finds one thread of the project by id, and no thread of another project or the Y2", () => {
	const project = store.addLocalProject("/work/shop-app");
	chat("c1", "/work/shop-app", "fix the cart", "Fixed it.");
	chat("c-other", "/work/elsewhere", "unrelated");
	const source = localY2Source(store, project.id);
	expect(source?.thread("c1")?.title).toBeTruthy();
	expect(source?.thread("c-other")).toBeNull();
	expect(source?.thread(project.y2ChatId)).toBeNull();
	expect(source?.thread("missing")).toBeNull();
});

it("leaves out an archived thread", () => {
	const project = store.addLocalProject("/work/shop-app");
	chat("c1", "/work/shop-app", "fix the cart");
	store.setChatMeta("c1", { hiddenAt: 1 });
	expect(localY2Source(store, project.id)?.threads()).toEqual([]);
});

it("has no source for a project that is gone or has no Y2", () => {
	const project = store.addLocalProject("/work/shop-app");
	expect(localY2Source(store, "local-unknown")).toBeNull();
	store.setLocalProjectY2(project.id, false);
	expect(localY2Source(store, project.id)).toBeNull();
});
