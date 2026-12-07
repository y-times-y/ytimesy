import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { latestCanvasRevision } from "../../../../../src/domain/canvas.ts";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import { readDetail, readPage } from "./chat-reads.ts";
import { ChatStore } from "./store.ts";

/**
 * A canvas the agent shows in a chat on this computer lives in the chat's
 * items in the local encrypted store (never the server): written with the
 * turn, read back whole, left out of a page read (the page diet) and read
 * whole by id, and counted for the next revision.
 */
let dir: string;
let store: ChatStore;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-canvas-store-"));
	store = ChatStore.open(dir, crypto.randomBytes(32));
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

const MARKER = "CANVAS-MARKER-7f3a";
const page = `<!doctype html><p>${MARKER} ${"x".repeat(30_000)}</p>`;
const canvas = (id: string, revision: number) =>
	({
		kind: "canvas",
		id,
		title: "Sales chart",
		revision,
		html: page,
	}) as unknown as SessionItem;
const user = (id: string) =>
	({ kind: "userMessage", id, text: `ask ${id}` }) as unknown as SessionItem;

function turn(n: number, items: SessionItem[]) {
	store.receiveTurn({
		chatId: "c1",
		turnId: `turn${n}`,
		epoch: "e1",
		fromId: `u${n}`,
		items: [items[0] as SessionItem],
		messages: [{ role: "user", content: "x" }],
		messagesFrom: 0,
	});
	store.finalizeTurn({
		chatId: "c1",
		turnId: `turn${n}`,
		state: "completed",
		fromId: `u${n}`,
		items,
	});
}

describe("a canvas in a local chat's store", () => {
	it("round-trips whole, sealed on disk, and counts the next revision across turns", () => {
		turn(0, [user("u0"), canvas("cv1", 1)]);
		turn(1, [user("u1"), canvas("cv2", 2)]);
		const items = store.items("c1").map((entry) => entry.item as SessionItem);
		const canvases = items.filter((item) => item.kind === "canvas");
		expect(
			canvases.map((item) => (item as { revision: number }).revision),
		).toEqual([1, 2]);
		expect((canvases[1] as unknown as { html: string }).html).toBe(page);
		expect(latestCanvasRevision(items, "Sales chart")).toBe(2);
		// Sealed: the html is nowhere in the database files in the clear.
		for (const name of fs.readdirSync(dir)) {
			const file = path.join(dir, name);
			if (fs.statSync(file).isFile())
				expect(fs.readFileSync(file).includes(MARKER)).toBe(false);
		}
	});

	it("leaves the html out of a page read and gives it whole by id (the page diet)", () => {
		turn(0, [user("u0"), canvas("cv1", 1)]);
		const read = readPage(store, { chatId: "c1" });
		if (!read.local) throw new Error("expected a local page");
		const shown = read.items.find(
			(item) => item.kind === "canvas",
		) as unknown as {
			html: unknown;
			htmlOmitted: boolean;
			detailSession: string;
			revision: number;
			title: string;
		};
		expect(shown.html).toBeNull();
		expect(shown.htmlOmitted).toBe(true);
		expect(shown.detailSession).toBe("c1");
		expect([shown.title, shown.revision]).toEqual(["Sales chart", 1]);
		expect(JSON.stringify(read.items)).not.toContain(MARKER);
		const whole = readDetail(store, { chatId: "c1", itemId: "cv1" });
		if (!whole.local) throw new Error("expected a local detail");
		expect(JSON.parse(whole.json as string).html).toBe(page);
	});
});
