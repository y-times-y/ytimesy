import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import type { LocalHelperRecord } from "../../../../../src/server/jobs/local-helpers.ts";
import { storeLiveReadHandler } from "./live-reads.ts";
import { ChatStore } from "./store.ts";

/**
 * A live read answered from the real encrypted local store (the phase-1 read
 * APIs): paging by turns, deltas by revision, a subscription that sees new
 * items, details, canvases, blobs and titles.
 */
let dir: string;
let store: ChatStore;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-livereads-"));
	store = ChatStore.open(dir, crypto.randomBytes(32));
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

const user = (id: string, text: string) =>
	({ kind: "userMessage", id, text }) as unknown as SessionItem;
const agent = (id: string, text: string) =>
	({ kind: "agentMessage", id, text }) as unknown as SessionItem;

/** `turns` turns of one user message and one answer each. */
function seed(chat: string, turns: number) {
	const items: SessionItem[] = [];
	for (let turn = 1; turn <= turns; turn++) {
		items.push(user(`u${turn}`, `question ${turn} SECRET`));
		items.push(agent(`a${turn}`, `answer ${turn}`));
	}
	store.receiveTurn({
		chatId: chat,
		turnId: "t1",
		epoch: "e1",
		fromId: "u1",
		items,
		messages: [{ role: "user", content: "x" }],
		messagesFrom: 0,
	});
	store.finalizeTurn({
		chatId: chat,
		turnId: "t1",
		state: "completed",
		fromId: "u1",
		items,
	});
}

describe("the store as a live read source", () => {
	it("knows which chats it holds", () => {
		seed("c1", 2);
		const handler = storeLiveReadHandler(store);
		expect(handler.has("c1")).toBe(true);
		expect(handler.has("someone-elses")).toBe(false);
	});

	it("names the chat's model on the page it opens on (its last send or pick here), so a browser shows the chat's own model", async () => {
		seed("c1", 1);
		const handler = storeLiveReadHandler(store);
		expect(
			((await handler.page("c1", {})) as { model?: string }).model,
		).toBeUndefined();
		store.setChatMeta("c1", {
			fields: { listedModelId: "local/anthropic/claude-b", listedModelAt: 42 },
		});
		expect(
			(await handler.page("c1", {})) as { model?: string; modelAt?: number },
		).toMatchObject({ model: "local/anthropic/claude-b", modelAt: 42 });
	});

	it("says a chat moved to the cloud, so a browser stops reading this computer's old copy", async () => {
		seed("c1", 1);
		const handler = storeLiveReadHandler(store);
		expect(await handler.page("c1", {})).not.toHaveProperty("moved");
		expect(await handler.since("c1", 0)).not.toHaveProperty("moved");
		store.setChatMeta("c1", { movedToCloud: true });
		expect(await handler.page("c1", {})).toMatchObject({ moved: true });
		expect(await handler.since("c1", 0)).toMatchObject({ moved: true });
	});

	it("pages the latest turns, then the page before with its anchor", async () => {
		seed("c1", 10);
		const handler = storeLiveReadHandler(store);
		const latest = (await handler.page("c1", { turns: 4 })) as {
			items: { item: { id: string }; position: number }[];
			hasOlderItems: boolean;
			itemsRev: number;
		};
		expect(latest.items.map((entry) => entry.item.id)).toEqual([
			"u7",
			"a7",
			"u8",
			"a8",
			"u9",
			"a9",
			"u10",
			"a10",
		]);
		expect(latest.hasOlderItems).toBe(true);
		const older = (await handler.page("c1", {
			turns: 4,
			beforeId: "u7",
		})) as typeof latest;
		expect(older.items.map((entry) => entry.item.id)).toEqual([
			"u3",
			"a3",
			"u4",
			"a4",
			"u5",
			"a5",
			"u6",
			"a6",
		]);
		// An anchor the chat no longer holds: the viewer reads again.
		const gone = (await handler.page("c1", { beforeId: "nope" })) as {
			restart?: boolean;
		};
		expect(gone.restart).toBe(true);
	});

	it("opens a long chat on its last turns (the open page's rules), reading only its newest items and this chat's row", async () => {
		seed("long", 300);
		seed("other", 2);
		const handler = storeLiveReadHandler(store);
		const reads = { items: 0, chats: 0 };
		const items = store.items.bind(store);
		const chats = store.chats.bind(store);
		store.items = (chatId) => {
			reads.items++;
			return items(chatId);
		};
		store.chats = () => {
			reads.chats++;
			return chats();
		};
		expect(await handler.has("long")).toBe(true);
		const page = (await handler.page("long", {})) as {
			items: { item: { id: string }; position: number; rev: number }[];
			hasOlderItems: boolean;
			itemsRev: number;
			state: string;
		};
		// Four turns are eight short items: under the open page's floor, so ten turns.
		expect(page.items.map((entry) => entry.item.id)).toEqual(
			Array.from({ length: 10 }, (_, k) => [
				`u${291 + k}`,
				`a${291 + k}`,
			]).flat(),
		);
		expect(page.items[0]?.position).toBe(580);
		expect(page.hasOlderItems).toBe(true);
		expect(page.itemsRev).toBeGreaterThan(0);
		expect(page.state).toBe("idle");
		// An asked number of turns is kept.
		const asked = (await handler.page("long", { turns: 4 })) as typeof page;
		expect(asked.items).toHaveLength(8);
		// A delta and one item in full read only what they answer with.
		const since = (await handler.since("long", 0)) as { items: unknown[] };
		expect(since.items).toHaveLength(200);
		expect(await handler.since("long", page.itemsRev)).toMatchObject({
			items: [],
		});
		expect(await handler.detail("long", "u5")).toMatchObject({
			position: 8,
			item: { id: "u5" },
		});
		expect(reads).toEqual({ items: 0, chats: 0 });
	});

	it("answers since(rev) with only the newer items and the chat's revision", async () => {
		seed("c1", 3);
		const handler = storeLiveReadHandler(store);
		const all = (await handler.since("c1", 0)) as {
			items: unknown[];
			itemsRev: number;
			state: string;
		};
		expect(all.items).toHaveLength(6);
		expect(all.state).toBe("idle");
		const none = (await handler.since("c1", all.itemsRev)) as {
			items: unknown[];
		};
		expect(none.items).toEqual([]);
	});

	it("a subscription emits what arrives while it is open and stops when aborted", async () => {
		seed("c1", 1);
		const handler = storeLiveReadHandler(store, { pollMs: 20 });
		const rev = store.chats()[0]?.itemsRev ?? 0;
		const seen: { items: { item: { id: string } }[] }[] = [];
		const abort = new AbortController();
		const running = handler.subscribe(
			"c1",
			rev,
			async (delta) => {
				seen.push(delta as never);
			},
			abort.signal,
		);
		await new Promise((resolve) => setTimeout(resolve, 80));
		expect(seen).toEqual([]);
		store.receiveTurn({
			chatId: "c1",
			turnId: "t2",
			epoch: "e1",
			fromId: "u2",
			items: [user("u2", "next SECRET")],
			messages: [{ role: "user", content: "y" }],
			messagesFrom: 1,
		});
		for (let index = 0; index < 100 && seen.length === 0; index++)
			await new Promise((resolve) => setTimeout(resolve, 20));
		expect(seen[0]?.items.map((entry) => entry.item.id)).toContain("u2");
		abort.abort();
		await running;
	});

	it("reads one item in full, a canvas, a blob (with a range) and titles", async () => {
		seed("c1", 2);
		store.putCanvas("c1", "cv1", 1, { html: "<p>canvas</p>" });
		const hash = store.putBlob(new Uint8Array([1, 2, 3, 4, 5, 6]), "image/png");
		const handler = storeLiveReadHandler(store, {
			titleOf: (id) => (id === "c1" ? "Fix the login bug" : null),
			files: async (_chat, filePath) => ({ listing: filePath ?? "all" }),
		});
		expect(
			(await handler.detail("c1", "a2")) as { item: { text: string } },
		).toMatchObject({
			item: { text: "answer 2" },
		});
		expect(await handler.detail("c1", "missing")).toBeNull();
		expect(await handler.canvas("c1", "cv1")).toEqual({
			html: "<p>canvas</p>",
		});
		expect(await handler.canvas("c1", "other")).toBeNull();
		expect(Array.from((await handler.blob("c1", hash, {})) ?? [])).toEqual([
			1, 2, 3, 4, 5, 6,
		]);
		expect(
			Array.from((await handler.blob("c1", hash, { from: 2, to: 4 })) ?? []),
		).toEqual([3, 4]);
		expect(await handler.blob("c1", "f".repeat(64), {})).toBeNull();
		expect(await handler.titles(["c1", "c2"])).toEqual({
			c1: "Fix the login bug",
		});
		expect(await handler.files("c1", "src")).toEqual({ listing: "src" });
		expect(await storeLiveReadHandler(store).files("c1", undefined)).toBeNull();
		expect(await storeLiveReadHandler(store).titles(["c1"])).toEqual({});
	});
});

// The owner's report: on the web view of a chat on this computer, its helpers'
// finish cards were missing (the web had no way to read a computer's helpers).
describe("a chat's helpers, for the web's agents list and finish cards", () => {
	it("answers the chat's own helpers with their last turns, never another chat's", async () => {
		seed("lead", 1);
		seed("h1", 4);
		seed("x", 1);
		const record = {
			id: "h1",
			parentId: "lead",
			rootId: "lead",
			userId: "u1",
			projectId: "p1",
			title: "Read the readme",
			role: "researcher",
			harness: "api",
			listedModelId: "local/codex/gpt-test",
			prompt: "read it",
			placement: "shared",
			access: "read_only",
			budget: { steps: 40, minutes: 20, tokens: 1000 },
			fork: null,
			vm: null,
			taskState: "done",
			turnStatus: "idle",
			steps: 1,
			createdAt: "2026-12-08T10:00:00.000Z",
			updatedAt: "2026-12-08T10:00:00.000Z",
		} as unknown as LocalHelperRecord;
		store.putHelper(record);
		store.putHelper({ ...record, id: "x", parentId: "other", rootId: "other" });
		const read = (await storeLiveReadHandler(store).helpers?.("lead")) as {
			helpers: { id: string; taskState: string }[];
			pages: Record<string, { items: SessionItem[] }>;
		};
		expect(read.helpers.map((helper) => [helper.id, helper.taskState])).toEqual(
			[["h1", "done"]],
		);
		expect(Object.keys(read.pages)).toEqual(["h1"]);
		// Its transcript, read as the app's own agents list reads a helper.
		expect(read.pages.h1?.items.length).toBeGreaterThan(0);
	});
});
