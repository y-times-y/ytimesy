import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withCommandLeftBehind } from "../../../../../src/domain/background-command.ts";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import { listChats, readPage } from "./chat-reads.ts";
import { ChatStore } from "./store.ts";

/**
 * Move to computer for a local-only user (docs/design/local-only-chats.md, 4.6):
 * the cloud chat's items become this computer's own chat, whole, before the
 * server is asked to let it go.
 */
let dir: string;
let store: ChatStore;
const KEY = crypto.randomBytes(32);
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-adopt-cloud-"));
	store = ChatStore.open(dir, KEY);
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

const CHAT = "11111111-1111-4111-8111-111111111111";
const items = [
	{ kind: "userMessage", id: "u1", text: "fix the redirect" },
	{ kind: "agentMessage", id: "a1", text: "done", phase: "final_answer" },
	{ kind: "userMessage", id: "u2", text: "thanks" },
] as unknown as SessionItem[];

it("writes the cloud chat as this computer's own chat: same id, its items in order, its folder and branch, and it is a local-only chat", () => {
	expect(
		store.adoptCloudChat({
			chatId: CHAT,
			title: "Fix the redirect",
			folder: "/work/app",
			branch: "ytimesy/c1",
			items,
		}),
	).toEqual({ written: true });
	const listed = listChats(store);
	if (!listed.available) throw new Error("expected available");
	expect(listed.chats).toHaveLength(1);
	expect(listed.chats[0]).toMatchObject({
		id: CHAT,
		title: "Fix the redirect",
		folder: "/work/app",
		branch: "ytimesy/c1",
		localOnly: true,
		complete: true,
		state: "idle",
	});
	// Not the import's tag: it is an ordinary chat of this computer.
	expect(listed.chats[0]?.imported).toBeUndefined();
	const page = readPage(store, { chatId: CHAT });
	if (!page.local) throw new Error("expected a local read");
	expect(
		store.items(CHAT).map((row) => (row.item as { id: string }).id),
	).toEqual(["u1", "a1", "u2"]);
});

it("leaves a chat this computer already holds as it is, and says so", () => {
	store.adoptCloudChat({
		chatId: CHAT,
		title: "First",
		folder: "/work/app",
		branch: null,
		items: items.slice(0, 1),
	});
	expect(
		store.adoptCloudChat({
			chatId: CHAT,
			title: "Second",
			folder: "/work/app",
			branch: null,
			items,
		}),
	).toEqual({ written: false, reason: "here" });
	expect(store.items(CHAT)).toHaveLength(1);
});

it("is all or nothing: a chat that cannot be written leaves no row behind", () => {
	const broken = [
		{ kind: "userMessage", id: "u1", text: "ok" },
		// Not an item the store can seal (a cycle).
		(() => {
			const cycle: Record<string, unknown> = { kind: "agentMessage", id: "a1" };
			cycle.self = cycle;
			return cycle;
		})(),
	] as unknown as SessionItem[];
	expect(() =>
		store.adoptCloudChat({
			chatId: CHAT,
			title: "Broken",
			folder: "/work/app",
			branch: null,
			items: broken,
		}),
	).toThrow();
	const listed = listChats(store);
	if (!listed.available) throw new Error("expected available");
	expect(listed.chats).toEqual([]);
});

/** A chat that went to the cloud and comes back: this computer kept its old copy. */
describe("a chat this computer moved to the cloud", () => {
	const TURN = "22222222-2222-4222-8222-222222222222";
	const all = [
		{ kind: "userMessage", id: "u1", text: "fix the redirect" },
		{ kind: "agentMessage", id: "a1", text: "done", phase: "final_answer" },
	] as unknown as SessionItem[];
	const inCloud = [
		// The database gives the keys in another order.
		{ text: "fix the redirect", id: "u1", kind: "userMessage" },
		{ phase: "final_answer", text: "done", id: "a1", kind: "agentMessage" },
		{ kind: "userMessage", id: "u2", text: "and the tests" },
		{ kind: "agentMessage", id: "a2", text: "added", phase: "final_answer" },
	] as unknown as SessionItem[];
	const ids = (chatId = CHAT) =>
		store.items(chatId).map((row) => (row.item as { id: string }).id);
	const meta = (chatId = CHAT) => store.chatInfo(chatId)?.meta;
	const others = () =>
		store
			.chatInfos()
			.map((info) => info.id)
			.filter((id) => id !== CHAT);
	const come = (over: object = {}) =>
		store.adoptCloudChat({
			chatId: CHAT,
			title: "Fix the redirect",
			folder: "/work/app",
			branch: "ytimesy/c1",
			items: inCloud,
			rev: "9",
			...over,
		});
	beforeEach(() => {
		store.receiveTurn({
			chatId: CHAT,
			turnId: TURN,
			epoch: "e",
			fromId: "u1",
			items: all,
			messages: [{ role: "user", content: "fix the redirect" }],
			messagesFrom: 0,
			modelId: "m",
		});
		store.finalizeTurn({
			chatId: CHAT,
			turnId: TURN,
			state: "completed",
			fromId: "u1",
			items: all,
		});
		store.setChatMeta(CHAT, {
			localOnly: true,
			folder: "/work/app",
			movedToCloud: true,
			placedProject: "local-folder-1",
			turnCount: 1,
		});
	});

	it("takes the cloud's history in place of the copy it holds, with nothing kept aside", () => {
		expect(come()).toEqual({ written: true, cloudAdded: true });
		expect(ids()).toEqual(["u1", "a1", "u2", "a2"]);
		expect(others()).toEqual([]);
		expect(meta()).toMatchObject({ localOnly: true, branch: "ytimesy/c1" });
	});

	it("says when the cloud added nothing", () => {
		expect(come({ items: inCloud.slice(0, 2) })).toEqual({ written: true });
	});

	it("is still the cloud's chat until the server let it go, also after a restart", () => {
		come();
		expect(meta()).toMatchObject({ movedToCloud: true, returning: "9" });
		store.close();
		store = ChatStore.open(dir, KEY);
		expect(store.returningChats()).toEqual([{ chatId: CHAT, rev: "9" }]);
		store.settleReturn(CHAT, true);
		expect(meta()?.movedToCloud).toBeUndefined();
		expect(meta()?.returning).toBeUndefined();
		expect(store.returningChats()).toEqual([]);
	});

	it("stays the cloud's chat when the server did not let it go", () => {
		come();
		store.settleReturn(CHAT, false);
		expect(meta()?.movedToCloud).toBe(true);
		expect(store.returningChats()).toEqual([]);
	});

	it("can be continued: the next turn has what was said in both places", () => {
		come();
		store.settleReturn(CHAT, true);
		expect(store.lastTurnState(CHAT)).toBe("completed");
		expect(
			store
				.messages(CHAT)
				.map((row) => (row.message as { content: string }).content),
		).toEqual(["fix the redirect", "done", "and the tests", "added"]);
		// The turns that ran here stay counted in Usage.
		expect(store.turns().some((turn) => turn.id === TURN)).toBe(true);
	});

	it("keeps the old copy aside, whole, when it holds something the cloud does not", () => {
		for (const extra of [
			[...all, { kind: "agentMessage", id: "only-here", text: "x" }],
			[all[0], { ...all[1], text: "another ending" }],
		] as unknown as SessionItem[][]) {
			store.finalizeTurn({
				chatId: CHAT,
				turnId: TURN,
				state: "completed",
				fromId: "u1",
				items: extra,
			});
			const answer = come();
			const kept = (answer as { keptAside?: string }).keptAside as string;
			expect(answer).toEqual({
				written: true,
				cloudAdded: true,
				keptAside: kept,
			});
			expect(others()).toContain(kept);
			expect(store.items(kept).map((row) => row.item)).toEqual(extra);
			expect(ids()).toEqual(["u1", "a1", "u2", "a2"]);
			// It is a chat of this computer that can be opened and continued.
			expect(meta(kept)).toMatchObject({
				localOnly: true,
				folder: "/work/app",
				placedProject: "local-folder-1",
			});
			expect(meta(kept)?.movedToCloud).toBeUndefined();
			expect(meta(kept)?.branch).toBeUndefined();
			// Its own name, and where it comes from.
			expect(store.chatInfo(kept)?.title).toMatch(
				/^fix the redirect \(kept from this computer\)$/i,
			);
			expect(store.lastTurnState(kept)).toBe("completed");
			expect(store.messages(kept).length).toBeGreaterThan(0);
		}
	});

	it("a command the move showed as left running is not something the cloud lacks", () => {
		const running = [
			...all,
			{
				kind: "commandExecution",
				id: "c1",
				command: "npm run dev",
				status: "running",
				background: { id: "b1", label: "dev", startedAt: 1 },
			},
		] as unknown as SessionItem[];
		store.finalizeTurn({
			chatId: CHAT,
			turnId: TURN,
			state: "completed",
			fromId: "u1",
			items: running,
		});
		const left = withCommandLeftBehind(
			running[2] as unknown as Record<string, unknown>,
			123,
		);
		expect(
			come({ items: [...inCloud.slice(0, 2), left, ...inCloud.slice(2)] }),
		).toEqual({ written: true, cloudAdded: true });
		// How it went is this computer's to say.
		expect(store.items(CHAT)[2]?.item).toEqual(running[2]);
	});

	it("waits while something of the copy is not settled here", () => {
		store.setChatMeta(CHAT, { movedRest: { after: "a1" } });
		expect(come()).toEqual({ written: false, reason: "unsent" });
		store.setChatMeta(CHAT, { movedRest: undefined });
		store.queuePut({
			messageId: "q1",
			chatId: CHAT,
			seq: 1,
			body: { text: "later" },
		} as never);
		expect(come()).toEqual({ written: false, reason: "waiting" });
		expect(ids()).toEqual(["u1", "a1"]);
	});

	it("never replaces a chat that lives here", () => {
		store.setChatMeta(CHAT, { movedToCloud: undefined });
		expect(come()).toEqual({ written: false, reason: "here" });
		expect(ids()).toEqual(["u1", "a1"]);
	});

	it("a crash in the middle leaves the old copy whole", () => {
		const extra = [
			...all,
			{ kind: "agentMessage", id: "only-here", text: "x" },
		] as unknown as SessionItem[];
		store.finalizeTurn({
			chatId: CHAT,
			turnId: TURN,
			state: "completed",
			fromId: "u1",
			items: extra,
		});
		store.close();
		store = ChatStore.open(dir, KEY, {
			hook: (point: string) => {
				if (point === "adopt-cloud-chat:mid") throw new Error("killed");
			},
		} as never);
		expect(() => come()).toThrow("killed");
		store.close();
		store = ChatStore.open(dir, KEY);
		expect(store.items(CHAT).map((row) => row.item)).toEqual(extra);
		expect(others()).toEqual([]);
		expect(meta()?.returning).toBeUndefined();
		expect(meta()?.movedToCloud).toBe(true);
	});
});
