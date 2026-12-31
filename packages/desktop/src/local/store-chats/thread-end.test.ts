import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
	queuedUserItem,
	type SessionItem,
} from "../../../../../src/domain/session-item.ts";
import { ChatStore } from "./store.ts";
import { threadEndOf } from "./thread-end.ts";

let dir: string;
let store: ChatStore;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-end-"));
	store = ChatStore.open(dir, crypto.randomBytes(32));
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

const item = (value: Record<string, unknown>) =>
	value as unknown as SessionItem;
const sent = (by: "person" | "wake") =>
	queuedUserItem("fix the cart", "u0", undefined, [], by) as SessionItem;
const asked = sent("person");
const woke = sent("wake");
const reply = item({ kind: "agentMessage", id: "a0", text: "Fixed it." });
const question = item({ kind: "userQuestion", id: "q0", questions: [] });

function chat(
	chatId: string,
	items: SessionItem[],
	meta: Record<string, unknown> = { localOnly: true },
) {
	const turn = { chatId, turnId: `${chatId}-t0`, fromId: "u0", items };
	store.receiveTurn({
		...turn,
		epoch: "e1",
		messages: [{ role: "user", content: "x" }],
		messagesFrom: 0,
	});
	store.finalizeTurn({ ...turn, state: "completed" });
	store.setChatMeta(chatId, { folder: "/work/shop", ...meta });
}

it("says how a thread of this computer ended", () => {
	chat("c1", [asked, reply]);
	chat("c2", [asked, question]);
	expect(threadEndOf(store, "c1", "completed")).toBe("finished");
	expect(threadEndOf(store, "c1", "failed")).toBe("failed");
	expect(threadEndOf(store, "c2", "completed")).toBe("question");
});

it("says nothing when the person stopped it", () => {
	chat("c1", [asked, reply]);
	expect(threadEndOf(store, "c1", "cancelled")).toBeNull();
});

it("leaves threads the server holds to the server, and side chats alone", () => {
	chat("c1", [asked, reply], {});
	chat("c2", [asked, reply], { localOnly: true, movedToCloud: true });
	chat("c3", [asked, reply], { localOnly: true, sideOf: "c1" });
	for (const id of ["c1", "c2", "c3", "unknown"])
		expect(threadEndOf(store, id, "completed")).toBeNull();
});

it("a Super agent's own wake is said only when it needs the person", () => {
	const project = store.addLocalProject("/work/shop");
	const id = project.y2ChatId;
	chat(id, [woke, reply]);
	expect(threadEndOf(store, id, "completed")).toBeNull();
	const other = store.addLocalProject("/work/blog").y2ChatId;
	chat(other, [woke, question]);
	expect(threadEndOf(store, other, "completed")).toBe("question");
	const third = store.addLocalProject("/work/docs").y2ChatId;
	chat(third, [asked, reply]);
	expect(threadEndOf(store, third, "completed")).toBe("finished");
});
