import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	applySessionDelta,
	type HeldSessionRead,
} from "../../../../../src/domain/session-delta.ts";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import {
	latestTranscriptPage,
	OPEN_PAGE_FALLBACK_TURNS,
	OPEN_PAGE_MIN_ITEMS,
	OPEN_PAGE_TURNS,
	olderTranscriptPage,
} from "../../../../../src/domain/transcript-page.ts";
import {
	listChats,
	readDetail,
	readPage,
	readSince,
	rememberView,
} from "./chat-reads.ts";
import { ChatStore } from "./store.ts";

let dir: string;
let store: ChatStore;
const KEY = crypto.randomBytes(32);
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-chatreads-"));
	store = ChatStore.open(dir, KEY);
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

const user = (id: string, text = `ask ${id}`) =>
	({ kind: "userMessage", id, text }) as unknown as SessionItem;
const reply = (id: string, text = `answer ${id}`) =>
	({ kind: "agentMessage", id, text }) as unknown as SessionItem;
const tool = (id: string, output: string) =>
	({
		kind: "dynamicToolCall",
		id,
		tool: "execute_command",
		input: JSON.stringify({ command: "ls" }),
		output,
		status: "completed",
	}) as unknown as SessionItem;

/** A chat of `turns` turns, each a message, a tool call and a reply, written like the runner writes them. */
/** The list's chats (the list is the unavailable shape only when the store is off). */
function chatsOf(target: ChatStore) {
	const list = listChats(target);
	if (!("chats" in list)) throw new Error("the chat list is unavailable");
	return list.chats;
}

function seedChat(chatId: string, turns: number, bigOutput = "ok") {
	const all: SessionItem[] = [];
	for (let turn = 0; turn < turns; turn++) {
		const items = [
			user(`u${turn}`),
			tool(`t${turn}`, bigOutput),
			reply(`a${turn}`),
		];
		all.push(...items);
		const first = turn === 0;
		const messages = first
			? [{ role: "user", content: "x" }]
			: [
					{ role: "user", content: "x" },
					{ role: "assistant", content: "y" },
					{ role: "user", content: "z" },
				];
		store.receiveTurn({
			chatId,
			turnId: `turn${turn}`,
			epoch: "e1",
			fromId: `u${turn}`,
			items: [items[0] as SessionItem],
			messages,
			messagesFrom: first ? 0 : 0,
		});
		store.finalizeTurn({
			chatId,
			turnId: `turn${turn}`,
			state: "completed",
			fromId: `u${turn}`,
			items,
		});
	}
	return all;
}

describe("local page reads", () => {
	it("opens on the last turns with the server's page rules", () => {
		const all = seedChat("c1", 40);
		const page = readPage(store, { chatId: "c1" });
		expect(page.local).toBe(true);
		if (!page.local) return;
		// Four short turns do not fill a screen: the page is widened once, as the server's is.
		expect(
			latestTranscriptPage(all, OPEN_PAGE_TURNS).items.length,
		).toBeLessThan(OPEN_PAGE_MIN_ITEMS);
		const expected = latestTranscriptPage(all, OPEN_PAGE_FALLBACK_TURNS);
		expect(page.items.map((item) => item.id)).toEqual(
			expected.items.map((item) => item.id),
		);
		expect(page.hasOlderItems).toBe(true);
		expect(page.token).toEqual({ rev: expect.any(Number), count: 120 });
		expect(page.turnStatus).toBe("completed");
	});

	it("pages older turns before an item, and says when the item is gone", () => {
		const all = seedChat("c1", 40);
		const first = readPage(store, { chatId: "c1" });
		if (!first.local) throw new Error("expected local");
		const beforeId = String(first.items[0]?.id);
		const older = readPage(store, { chatId: "c1", beforeId });
		if (!older.local) throw new Error("expected local");
		const expected = olderTranscriptPage(all, beforeId);
		expect(older.items.map((item) => item.id)).toEqual(
			expected?.items.map((item) => item.id),
		);
		expect(older.hasOlderItems).toBe(expected?.hasOlderItems);
		const gone = readPage(store, { chatId: "c1", beforeId: "nope" });
		expect(gone.local && gone.pageFound).toBe(false);
	});

	it("cuts a long tool output as a page read does and reads it whole by id", () => {
		const big = `${"line\n".repeat(900)}exit 0`;
		seedChat("c1", 2, big);
		const page = readPage(store, { chatId: "c1" });
		if (!page.local) throw new Error("expected local");
		const cut = page.items.find((item) => item.id === "t1") as unknown as {
			output: string;
			truncated?: boolean;
			detailSession?: string;
		};
		expect(cut.truncated).toBe(true);
		expect(cut.detailSession).toBe("c1");
		expect(cut.output.length).toBeLessThan(big.length);
		expect(cut.output.endsWith("exit 0")).toBe(true);
		const whole = readDetail(store, { chatId: "c1", itemId: "t1" });
		if (!whole.local) throw new Error("expected local");
		expect(JSON.parse(whole.json as string).output).toBe(big);
		expect(readDetail(store, { chatId: "c1", itemId: "nope" })).toEqual({
			local: true,
			json: null,
		});
	});

	it("reads a miss for a chat it does not hold, one that began before the store, and one marked incomplete", () => {
		expect(readPage(store, { chatId: "none" })).toEqual({
			local: false,
			reason: "absent",
		});
		// Its first turn here already had earlier messages: the copy starts mid-way.
		store.receiveTurn({
			chatId: "mid",
			turnId: "t",
			epoch: "e",
			fromId: "u9",
			items: [user("u9")],
			messages: [
				{ role: "user", content: "old" },
				{ role: "assistant", content: "old" },
				{ role: "user", content: "new" },
			],
			messagesFrom: 0,
		});
		expect(readPage(store, { chatId: "mid" })).toEqual({
			local: false,
			reason: "incomplete",
		});
		seedChat("c1", 2);
		store.setIncomplete("c1", "write failed: progress");
		expect(readPage(store, { chatId: "c1" })).toEqual({
			local: false,
			reason: "incomplete",
		});
		expect(readSince(store, { chatId: "c1", rev: 0, count: 0 })).toEqual({
			local: false,
			reason: "incomplete",
		});
		expect(readDetail(store, { chatId: "c1", itemId: "t1" })).toEqual({
			local: false,
			reason: "incomplete",
		});
	});
});

describe("a chat moved to the cloud", () => {
	it("is read from the server from then on: the local copy is a snapshot, not the chat", () => {
		seedChat("c1", 2);
		expect(readPage(store, { chatId: "c1" }).local).toBe(true);
		expect(chatsOf(store)[0]?.complete).toBe(true);
		store.setChatMeta("c1", { movedToCloud: true });
		expect(readPage(store, { chatId: "c1" })).toEqual({
			local: false,
			reason: "moved",
		});
		expect(readSince(store, { chatId: "c1", rev: 0, count: 0 })).toEqual({
			local: false,
			reason: "moved",
		});
		expect(readDetail(store, { chatId: "c1", itemId: "t1" })).toEqual({
			local: false,
			reason: "moved",
		});
		expect(chatsOf(store)[0]?.complete).toBe(false);
	});
});

describe("local delta reads", () => {
	it("tells nothing changed, then the tail from the first change, and builds the same view", () => {
		seedChat("c1", 3);
		const open = readPage(store, { chatId: "c1" });
		if (!open.local) throw new Error("expected local");
		const unchanged = readSince(store, { chatId: "c1", ...open.token });
		expect(unchanged).toMatchObject({ local: true, change: null });

		// A new turn streams in.
		store.receiveTurn({
			chatId: "c1",
			turnId: "turn3",
			epoch: "e1",
			fromId: "u3",
			items: [user("u3")],
			messages: [
				{ role: "user", content: "x" },
				{ role: "assistant", content: "y" },
				{ role: "user", content: "z" },
			],
			messagesFrom: 0,
		});
		store.appendProgress("c1", "turn3", "u3", [user("u3"), reply("a3", "par")]);
		const since = readSince(store, { chatId: "c1", ...open.token });
		if (!since.local) throw new Error("expected local");
		expect(since.turnStatus).toBe("running");
		expect(since.change?.anchorId).toBe("a2");
		expect(since.change?.tail.map((item) => item.id)).toEqual(["u3", "a3"]);

		const held: HeldSessionRead<{
			items: readonly SessionItem[];
			turnStatus: "idle" | "running" | "completed" | "failed";
			workspaceId: string | null;
			listedModelId: string;
			hasOlderItems?: boolean;
		}> = {
			view: {
				items: open.items,
				turnStatus: "completed",
				workspaceId: null,
				listedModelId: "",
				hasOlderItems: open.hasOlderItems,
			},
			token: open.token,
			queuedCount: 0,
			fullAt: 0,
		};
		const merged = applySessionDelta(
			held,
			{
				mode: "delta",
				token: since.token,
				row: {
					turnStatus: since.turnStatus,
					workspaceId: null,
					selectedBranch: null,
					listedModelId: "",
				},
				change: since.change ?? null,
				queued: [],
			},
			false,
		);
		const whole = readPage(store, { chatId: "c1" });
		if (!whole.local) throw new Error("expected local");
		expect(merged?.view.items.map((item) => item.id)).toEqual(
			[...open.items.map((i) => i.id), "u3", "a3"].filter(
				(id, index, list) => list.indexOf(id) === index,
			),
		);
		expect(whole.items.map((item) => item.id).slice(-2)).toEqual(["u3", "a3"]);
	});

	it("reads from a token that is not this store's as 'cannot tell'", () => {
		seedChat("c1", 2);
		const result = readSince(store, { chatId: "c1", rev: 999_999, count: 6 });
		expect(result).toMatchObject({ local: true, change: undefined });
	});
});

describe("titles and display fields", () => {
	it("keeps the title from the first message and merges what the page learned", () => {
		seedChat("c1", 1);
		store.receiveTurn({
			chatId: "c1",
			turnId: "again",
			epoch: "e1",
			fromId: "u5",
			items: [user("u5", "a different second message")],
			messages: [],
			messagesFrom: 0,
		});
		expect(listChats(store)).toMatchObject({
			available: true,
			chats: [{ id: "c1", title: "ask u0", complete: true }],
		});
		expect(
			rememberView(store, {
				chatId: "c1",
				fields: { canSend: true },
				folder: "~/code/app",
				branch: "main",
			}),
		).toBe(true);
		expect(rememberView(store, { chatId: "absent", folder: "x" })).toBe(false);
		const listed = listChats(store);
		if (!listed.available) throw new Error("expected available");
		expect(listed.chats[0]).toMatchObject({
			folder: "~/code/app",
			branch: "main",
		});
		const page = readPage(store, { chatId: "c1" });
		expect(page.local && page.fields).toEqual({ canSend: true });
	});

	it("marks a chat that moved to the cloud, so it is not listed or sent as a local-only chat any more", () => {
		seedChat("c1", 1);
		rememberView(store, { chatId: "c1", folder: "~/code/app" });
		store.setChatMeta("c1", { localOnly: true, movedToCloud: true });
		const listed = listChats(store);
		if (!listed.available) throw new Error("expected available");
		expect(listed.chats[0]).toMatchObject({ id: "c1", movedToCloud: true });
		expect(listed.chats[0]?.localOnly).toBeUndefined();
	});

	it("lists the model a chat made here was last sent or picked on, and the newer one after a switch", () => {
		seedChat("c1", 1);
		const modelOf = () => {
			const listed = listChats(store);
			if (!listed.available) throw new Error("expected available");
			return listed.chats[0]?.model;
		};
		// Nothing is guessed for a chat that has named no model.
		expect(modelOf()).toBeUndefined();
		rememberView(store, {
			chatId: "c1",
			fields: { listedModelId: "local/claude-code/claude-sonnet-5-5" },
		});
		expect(modelOf()).toBe("local/claude-code/claude-sonnet-5-5");
		rememberView(store, {
			chatId: "c1",
			fields: { listedModelId: "local/codex/gpt-6.1-sol" },
		});
		expect(modelOf()).toBe("local/codex/gpt-6.1-sol");
	});

	it("remembers which project a chat is listed under, for the sidebar without the server", () => {
		seedChat("c1", 1);
		expect(rememberView(store, { chatId: "c1", projectId: "project-1" })).toBe(
			true,
		);
		const listed = listChats(store);
		if (!listed.available) throw new Error("expected available");
		expect(listed.chats[0]).toMatchObject({ projectId: "project-1" });
		// Remembering a folder later does not forget the project.
		rememberView(store, { chatId: "c1", folder: "~/code/app" });
		const again = listChats(store);
		if (!again.available) throw new Error("expected available");
		expect(again.chats[0]).toMatchObject({
			projectId: "project-1",
			folder: "~/code/app",
		});
	});

	it("never writes the title or the display fields in the clear", () => {
		seedChat("c1", 1);
		rememberView(store, { chatId: "c1", folder: "FOLDER-SECRET" });
		store.close();
		const bytes = fs
			.readdirSync(dir)
			.filter((name) => name.startsWith("chats.db"))
			.map((name) => fs.readFileSync(path.join(dir, name)).toString("latin1"))
			.join("");
		expect(bytes).not.toContain("FOLDER-SECRET");
		expect(bytes).not.toContain("ask u0");
		store = ChatStore.open(dir, KEY);
	});
});

describe("an interrupted turn", () => {
	function crashed() {
		store.receiveTurn({
			chatId: "c1",
			turnId: "t1",
			epoch: "e1",
			fromId: "u1",
			items: [user("u1")],
			messages: [{ role: "user", content: "x" }],
			messagesFrom: 0,
		});
		store.appendProgress("c1", "t1", "u1", [user("u1"), reply("a1", "part")]);
	}

	it("reads as stopped after recovery: the message, the partial answer and the notice, never running", () => {
		crashed();
		store.recoverOrphans("e2");
		const page = readPage(store, { chatId: "c1" });
		if (!page.local) throw new Error("expected local");
		expect(page.turnStatus).toBe("completed");
		expect(page.items.map((item) => item.id)).toEqual([
			"u1",
			"a1",
			"t1:interrupted",
		]);
		const listed = listChats(store);
		if (!listed.available) throw new Error("expected available");
		expect(listed.chats[0]?.state).toBe("idle");
		const since = readSince(store, { chatId: "c1", rev: 0, count: 0 });
		if (!since.local) throw new Error("expected local");
		expect(since.turnStatus).toBe("completed");
	});

	it("a chat an earlier build left marked interrupted is not shown as running", () => {
		crashed();
		const raw = new DatabaseSync(path.join(dir, "chats.db"));
		raw.exec("update chat set state='interrupted'");
		raw.close();
		const page = readPage(store, { chatId: "c1" });
		if (!page.local) throw new Error("expected local");
		expect(page.turnStatus).toBe("completed");
	});
});

describe("folders", () => {
	it("the list names each allowed folder by the opaque id the server holds, so the page shows the real name", () => {
		seedChat("c1", 1);
		const listed = listChats(store, ["/Users/me/code/proof-app"]);
		if (!listed.available) throw new Error("expected available");
		const id = store.folderId("/Users/me/code/proof-app");
		expect(listed.folders?.[id]).toBe("/Users/me/code/proof-app");
		// Other spellings of it (macOS /private) name the same picked folder.
		expect(new Set(Object.values(listed.folders ?? {}))).toEqual(
			new Set(["/Users/me/code/proof-app"]),
		);
		const bare = listChats(store);
		if (!bare.available) throw new Error("expected available");
		expect(bare.folders).toBeUndefined();
	});

	it("also names a picked folder by the other spellings the picker may have given (a link, /private on macOS), answering with the picked one", () => {
		seedChat("c1", 1);
		const picked = "/private/var/tmp/proof-app";
		const listed = listChats(store, [picked]);
		if (!listed.available) throw new Error("expected available");
		expect(listed.folders?.[store.folderId(picked)]).toBe(picked);
		if (process.platform === "darwin")
			expect(listed.folders?.[store.folderId("/var/tmp/proof-app")]).toBe(
				picked,
			);
	});

	it("an opaque folder id from the server is never kept as the chat's folder", () => {
		seedChat("c1", 1);
		rememberView(store, { chatId: "c1", folder: "/Users/me/code/app" });
		rememberView(store, {
			chatId: "c1",
			folder: "folder:0123456789abcdef01234567",
		});
		const listed = listChats(store);
		if (!listed.available) throw new Error("expected available");
		expect(listed.chats[0]?.folder).toBe("/Users/me/code/app");
	});
});

describe("what runs in a chat (openCommands)", () => {
	const command = (id: string, exitCode?: number) =>
		({
			...tool(id, "started"),
			background: {
				id: `claude-${id}`,
				label: id,
				startedAt: 5,
				...(exitCode === undefined ? {} : { exitCode, endedAt: 9 }),
			},
		}) as unknown as SessionItem;
	const turn = (n: number, items: SessionItem[]) => {
		const at = {
			chatId: "c",
			turnId: `t${n}`,
			fromId: String(items[0]?.id),
		};
		store.receiveTurn({
			...at,
			epoch: "e",
			items: items.slice(0, 1),
			messages: [{ role: "user", content: "x" }],
			messagesFrom: 0,
		});
		store.finalizeTurn({ ...at, state: "completed", items });
	};
	const said = () => {
		const page = readPage(store, { chatId: "c", turns: 1 });
		if (!page.local) throw new Error(page.reason);
		return page;
	};
	const ids = () => said().openCommands?.running.map(({ id }) => id);

	it("names one from before the page, and follows its end, a new one and a turn rewritten shorter", () => {
		turn(0, [user("u0"), command("old"), reply("a0")]);
		for (let n = 1; n < 40; n++) turn(n, [user(`u${n}`), reply(`a${n}`)]);
		const first = said();
		expect(first.items.some((item) => String(item.id) === "old")).toBe(false);
		expect(ids()).toEqual(["claude-old"]);

		// The end is written on the old card: the page's turns do not change, the answer does.
		store.replaceItem("c", command("old", 0));
		const since = readSince(store, { chatId: "c", ...first.token });
		if (!since.local) throw new Error(since.reason);
		expect(since.openCommands?.running).toEqual([]);

		turn(40, [user("u40"), command("new"), command("other")]);
		expect(ids()).toEqual(["claude-new", "claude-other"]);
		turn(40, [user("u40"), command("new")]);
		expect(ids()).toEqual(["claude-new"]);
		// A store opened afresh finds the same.
		store.close();
		store = ChatStore.open(dir, KEY);
		expect(ids()).toEqual(["claude-new"]);
	});
});
