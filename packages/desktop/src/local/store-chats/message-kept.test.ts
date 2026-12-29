import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import { startDeviceRunner } from "../../../../../src/server/jobs/device-runner.ts";
import { resumeOutbox } from "../../../../../src/server/jobs/local-send.ts";
import { createLocalHooks } from "./local-turn-session.ts";
import { ChatStore } from "./store.ts";

/**
 * A message this computer took is never lost: not when the app dies as its turn
 * starts, not when another turn of the chat writes or is taken back, not when
 * the chat moves to the cloud. The real store, queue and runner; no server.
 */
const KEY = Buffer.alloc(32, 7);
const CHAT = "11111111-1111-4111-8111-111111111111";
const uuid = (n: number) => `4444444${n}-4444-4444-8444-444444444444`;
let dir: string;
let store: ChatStore;
let hook: (point: string) => void;
const open: ChatStore[] = [];
const opened = (directory: string) => {
	const next = ChatStore.open(directory, KEY, { hook: (at) => hook(at) });
	open.push(next);
	return next;
};
beforeEach(() => {
	hook = () => undefined;
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-message-kept-"));
	store = opened(path.join(dir, "store"));
});
afterEach(() => {
	hook = () => undefined;
	for (const one of open.splice(0)) one.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

const item = (kind: string, id: string) =>
	({ kind, id, text: id }) as unknown as SessionItem;
const ids = (from = store) =>
	from.items(CHAT).map((entry) => String(entry.item.id));

/** What the next launch finds when the app is killed at this very moment. */
function nextLaunch() {
	const copy = fs.mkdtempSync(path.join(dir, "killed-"));
	for (const name of ["chats.db", "chats.db-wal"])
		if (fs.existsSync(path.join(dir, "store", name)))
			fs.copyFileSync(path.join(dir, "store", name), path.join(copy, name));
	const next = opened(copy);
	next.recoverOrphans("launch-2");
	return {
		waiting: next.queueList(CHAT).map((entry) => entry.messageId),
		chat: next.items(CHAT).map((entry) => String(entry.item.id)),
	};
}

const KEYED = "sk-ant-not-a-key";
/** The runner over the store. Without a login a turn ends with that line; with one its model never answers. */
function start(login: () => Promise<string | null>) {
	const hooks = createLocalHooks({
		store,
		epoch: "launch-1",
		userId: "user-1",
		contentFree: true,
		localOnly: true,
		warn: () => undefined,
	});
	const runner = startDeviceRunner({
		edgeUrl: "https://edge.invalid",
		identity: "ytdi1.not-used",
		local: hooks,
		logins: { apiKey: login },
		allowed: () => true,
		fetch: ((target: RequestInfo | URL) =>
			String(target instanceof Request ? target.url : target).includes(
				"edge.invalid",
			)
				? Promise.reject(new Error("The server is unreachable."))
				: new Promise(() => undefined)) as typeof fetch,
		env: { ...process.env, YTIMESY_STATE_DIR: path.join(dir, "state") },
		pollMs: 60_000,
		registerMs: 60_000,
	});
	const send = (n: number) =>
		runner.startLocal?.({
			sentBy: "person",
			chatId: CHAT,
			text: `message ${n}`,
			modelId: "local/anthropic/claude-sonnet-5-5",
			clientTurnId: uuid(n),
			messageId: `m${n}`,
			...(n === 1 ? { newChat: { projectId: "p1", folder: dir } } : {}),
		});
	return { hooks, runner, send };
}

it("a waiting message is in the queue or in the chat at every moment its turn starts", async () => {
	let answer: (value: null) => void = () => undefined;
	const first = new Promise<null>((resolve) => {
		answer = resolve;
	});
	let asked = 0;
	// The first turn waits for its login; the second has one, as in the app.
	const { runner, send } = start(async () => (asked++ ? KEYED : first));
	try {
		await send(1);
		expect(await send(2)).toMatchObject({ queued: true });
		const killed: ReturnType<typeof nextLaunch>[] = [];
		hook = (point) => {
			if (point !== "queue-remove:after") return;
			hook = () => undefined;
			killed.push(nextLaunch());
		};
		answer(null);
		await vi.waitFor(() => expect(killed).toHaveLength(1), 5_000);
		expect(killed[0]?.waiting).toEqual([]);
		expect(killed[0]?.chat).toContain("m2");
	} finally {
		// The stopped turn is over before the store closes.
		await vi.waitFor(() => expect(runner.stopLocal(CHAT)).toBe(false), 5_000);
		await runner.stop();
	}
});

it("a chat that moved to the cloud starts nothing here: its waiting message is given back, not run unseen", async () => {
	let answer: (value: null) => void = () => undefined;
	const first = new Promise<null>((resolve) => {
		answer = resolve;
	});
	let asked = 0;
	const { hooks, runner, send } = start(() => {
		asked++;
		return first;
	});
	try {
		await send(1);
		expect(await send(2)).toMatchObject({ queued: true });
		hooks.history?.markMoved?.(CHAT, { after: null });
		answer(null);
		await vi.waitFor(() => expect(store.queueList(CHAT)).toEqual([]), 5_000);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(ids()).not.toContain("m2");
		expect(asked, "turns started here").toBe(1);
	} finally {
		await runner.stop();
	}
});

const receive = (
	into: ChatStore,
	turnId: string,
	items: SessionItem[],
	from = 0,
) =>
	into.receiveTurn({
		chatId: CHAT,
		turnId,
		epoch: "launch-1",
		fromId: String(items[0]?.id),
		items,
		messages: [...Array(from + 1)].map((_, n) => ({
			role: "user",
			content: `x${n}`,
		})),
		messagesFrom: 0,
	});
const finalize = (into: ChatStore, turnId: string, items: SessionItem[]) =>
	into.finalizeTurn({
		chatId: CHAT,
		turnId,
		state: "completed",
		fromId: String(items[0]?.id),
		items,
	});

it("a send the server refuses late takes nothing said after it away", async () => {
	const entry = (turnId: string, messageId: string) => ({
		chatId: CHAT,
		turnId,
		leaseId: "lease",
		messageId,
		startedAt: 1,
		text: messageId,
		modelId: "local/anthropic/claude-sonnet-5-5",
		contentFree: true,
	});
	const one = [item("userMessage", "m1"), item("agentMessage", "a1")];
	const two = [item("userMessage", "m2"), item("agentMessage", "a2")];
	// Two turns ran while the server could not be reached.
	receive(store, "t1", one.slice(0, 1));
	store.outboxPut(entry("t1", "m1"));
	finalize(store, "t1", one);
	receive(store, "t2", two.slice(0, 1), 1);
	store.outboxPut(entry("t2", "m2"));
	finalize(store, "t2", two);
	// It is back: the first is refused (too many at once), the second is taken.
	await resumeOutbox({
		client: {
			startSend: async (request: { turnId: string }) =>
				request.turnId === "t1"
					? { ok: false, code: "refused", message: "Too many messages." }
					: { ok: true, turn: {}, grant: "g", messageCount: 0 },
		} as never,
		store,
		outbox: store,
		live: new Set(),
		refused: () => undefined,
	});
	expect(ids()).toEqual(["m1", "a1", "m2", "a2"]);
	expect(store.messages(CHAT).map((entry) => entry.position)).toEqual([0, 1]);
});

it("a turn a replaced runner still finishes does not delete the turn after it", () => {
	// The replaced runner's own connection to the same database (host.ts keeps it to finish its turns).
	const replaced = opened(path.join(dir, "store"));
	const one = [item("userMessage", "m1"), item("agentMessage", "a1")];
	const two = [item("userMessage", "m2"), item("agentMessage", "a2")];
	receive(replaced, "t1", one.slice(0, 1));
	// The new runner holds no such turn: its sweep ends it, and the next message runs.
	store.recoverOrphans("launch-1", { live: new Set(), olderThanMs: -1 });
	receive(store, "t2", two.slice(0, 1), 1);
	finalize(store, "t2", two);
	finalize(replaced, "t1", one);
	expect(ids()).toContain("m2");
	expect(ids()).toContain("a2");
});
