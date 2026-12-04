import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import { ChatStore } from "./store.ts";
import { storeThreadSource } from "./y-squared-source.ts";

let dir: string;
let store: ChatStore;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-y2source-"));
	store = ChatStore.open(dir, crypto.randomBytes(32));
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

const item = (value: Record<string, unknown>) =>
	value as unknown as SessionItem;

/** One finished turn, written the way the runner writes it. */
function turn(chatId: string, n: number, items: SessionItem[]) {
	const first = items[0] as SessionItem;
	store.receiveTurn({
		chatId,
		turnId: `turn${n}`,
		epoch: "e",
		fromId: first.id,
		items: [first],
		messages: [{ role: "user", content: "x" }],
		messagesFrom: 0,
	});
	store.finalizeTurn({
		chatId,
		turnId: `turn${n}`,
		state: "completed",
		fromId: first.id,
		items,
	});
}

describe("a computer's Y² reads its threads from the store", () => {
	it("gives a thread's title, last request and last reply", () => {
		turn("c1", 0, [
			item({ kind: "userMessage", id: "u1", text: "fix the login redirect" }),
			item({ kind: "agentMessage", id: "a1", text: "Done: path kept." }),
		]);
		const found = storeThreadSource(store).thread("c1");
		expect(found).toMatchObject({
			id: "c1",
			lastRequest: "fix the login redirect",
			lastReply: "Done: path kept.",
		});
		expect(storeThreadSource(store).thread("nope")).toBeNull();
	});

	it("cuts a long request and reply to what a crew row holds", () => {
		turn("c1", 0, [
			item({ kind: "userMessage", id: "u1", text: "q".repeat(900) }),
			item({ kind: "agentMessage", id: "a1", text: "r".repeat(5000) }),
		]);
		const found = storeThreadSource(store).thread("c1");
		expect(found?.lastRequest?.length).toBeLessThanOrEqual(200);
		expect(found?.lastReply?.length).toBeLessThanOrEqual(600);
	});

	it("builds the final turn's outcome and the canvases, latest revision of each title", () => {
		turn("c1", 0, [
			item({ kind: "userMessage", id: "u1", text: "make a diagram" }),
			item({
				kind: "canvas",
				id: "k1",
				title: "Plan",
				revision: 1,
				html: "<p>one</p>",
			}),
			item({
				kind: "canvas",
				id: "k2",
				title: "Plan",
				revision: 2,
				html: "<p>two <img src=x></p>",
			}),
			item({ kind: "agentMessage", id: "a1", text: "Here it is." }),
		]);
		const source = storeThreadSource(store);
		const outcome = source.outcome("c1");
		expect(outcome?.items).toEqual([
			expect.objectContaining({ kind: "agentMessage", text: "Here it is." }),
		]);
		expect(outcome?.canvases).toEqual([
			expect.objectContaining({ title: "Plan", revision: 2, hasImages: true }),
		]);
		expect(source.canvas("c1", "plan")).toMatchObject({
			itemId: "k2",
			revision: 2,
			latestRevision: 2,
			html: "<p>two <img src=x></p>",
		});
		expect(source.canvas("c1", "missing")).toBeNull();
	});

	it("answers nothing for a copy that is incomplete (the server's row stands)", () => {
		turn("c1", 0, [
			item({ kind: "userMessage", id: "u1", text: "hi" }),
			item({ kind: "agentMessage", id: "a1", text: "hello" }),
		]);
		store.setIncomplete("c1", "test");
		const source = storeThreadSource(store);
		expect(source.thread("c1")).toBeNull();
		expect(source.outcome("c1")).toBeNull();
		expect(source.canvas("c1", "x")).toBeNull();
	});
});
