import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import { listChats } from "./chat-reads.ts";
import { ChatStore } from "./store.ts";

// How long a chat on this computer has been working, across its wake-ups
// (src/domain/work-stretch.ts), kept by the store and listed while it runs.
let dir: string;
let store: ChatStore;
let now = 0;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-stretch-"));
	now = 1_000_000;
	store = ChatStore.open(dir, crypto.randomBytes(32), { now: () => now });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function turn(id: string, sentBy: string) {
	const items = [
		{ kind: "userMessage", id: `u-${id}`, text: id, sentBy },
	] as unknown as SessionItem[];
	store.receiveTurn({
		chatId: "c1",
		turnId: id,
		epoch: "e1",
		fromId: `u-${id}`,
		items,
		messages: [{ role: "user", content: id }],
		messagesFrom: 0,
	});
	return (state: "completed" | "failed" | "cancelled" = "completed") =>
		store.finalizeTurn({
			chatId: "c1",
			turnId: id,
			state,
			fromId: `u-${id}`,
			items,
		});
}
const listed = () => {
	const list = listChats(store);
	return list.available
		? list.chats.find((chat) => chat.id === "c1")?.workedSince
		: null;
};

it("keeps the start through two wakes, and begins again for the next question", () => {
	const end = turn("ask", "person");
	expect(listed()).toBe(1_000_000);
	now += 60_000;
	end();
	expect(listed(), "listed only while it runs").toBeUndefined();
	for (const wake of ["report-1", "report-2"]) {
		now += 600_000;
		const ended = turn(wake, "helper");
		expect(listed(), wake).toBe(1_000_000);
		ended();
	}
	now += 60_000;
	turn("next", "person");
	expect(listed()).toBe(now);
});

it("a stop ends it, unless a message waits", () => {
	turn("ask", "person")("cancelled");
	now += 1_000;
	const second = turn("report", "helper");
	expect(listed()).toBe(now);
	const began = now;
	store.queuePut({ messageId: "m1", chatId: "c1" } as never);
	second("cancelled");
	now += 1_000;
	turn("m1", "person");
	expect(listed()).toBe(began);
});

it("the same turn run again keeps its start", () => {
	turn("ask", "person");
	now += 90_000;
	turn("ask", "person");
	expect(listed()).toBe(1_000_000);
});
