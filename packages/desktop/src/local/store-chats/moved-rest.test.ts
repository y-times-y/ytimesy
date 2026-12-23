import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import { createLocalHooks } from "./local-turn-session.ts";
import { ChatStore } from "./store.ts";

// The turn that moved its chat to the cloud ends after the chat left: the real
// store keeps its end as unsent, over a quit too, until the cloud has it.
const KEY = Buffer.alloc(32, 7);
const CHAT = "11111111-1111-4111-8111-111111111111";
let dir: string;
let store: ChatStore;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-moved-rest-"));
	store = ChatStore.open(dir, KEY);
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

const item = (kind: string, id: string) =>
	({ kind, id, text: id }) as unknown as SessionItem;
const historyOf = (epoch = "launch-1") => {
	const history = createLocalHooks({
		store,
		epoch,
		userId: "user-1",
		contentFree: true,
		localOnly: true,
	}).history;
	if (!history) throw new Error("no history hooks");
	return history;
};
function receive(turnId: string, items: SessionItem[]) {
	store.receiveTurn({
		chatId: CHAT,
		turnId,
		epoch: "launch-1",
		fromId: String(items[0]?.id),
		items,
		messages: [{ role: "user", content: "x" }],
		messagesFrom: 0,
	});
}
function end(turnId: string, items: SessionItem[]) {
	store.finalizeTurn({
		chatId: CHAT,
		turnId,
		state: "completed",
		fromId: String(items[0]?.id),
		items,
	});
}
const PLAN = [item("userMessage", "u1"), item("agentMessage", "a1")];
const YES = item("userMessage", "yes");
const ids = (history: ReturnType<typeof historyOf>) =>
	history.unsentRest?.().map((rest) => ({
		...rest,
		items: rest.items.map((entry) => (entry as { id: string }).id),
	}));

it("is the moving turn alone, once it ended, until the cloud has it", () => {
	receive("t1", PLAN);
	end("t1", PLAN);
	receive("t2", [YES]);
	const history = historyOf();
	expect(ids(history)).toEqual([]);
	history.markMoved?.(CHAT, { after: "a1" });
	expect(ids(history), "the turn still runs").toEqual([]);
	end("t2", [YES, item("dynamicToolCall", "tool"), item("agentMessage", "a2")]);
	expect(ids(history)).toEqual([
		{ chatId: CHAT, after: "a1", items: ["yes", "tool", "a2"] },
	]);
	history.restSent?.(CHAT);
	expect(ids(history)).toEqual([]);
	expect(ids(historyOf()), "at the next launch").toEqual([]);
	expect(store.chatInfo(CHAT)?.meta?.movedToCloud).toBe(true);
});

it("is still there after a quit in the middle of the turn, which then ends with a line that says so", () => {
	receive("t1", PLAN);
	end("t1", PLAN);
	receive("t2", [YES]);
	historyOf().markMoved?.(CHAT, { after: "a1" });
	store.close();
	store = ChatStore.open(dir, KEY);
	store.recoverOrphans("launch-2");
	const [rest] = ids(historyOf("launch-2")) ?? [];
	expect(rest).toMatchObject({ chatId: CHAT, after: "a1" });
	expect(rest?.items).toEqual(["yes", "t2:interrupted"]);
});

it("a chat that moved another way has nothing to send", () => {
	receive("t1", PLAN);
	end("t1", PLAN);
	const history = historyOf();
	history.markMoved?.(CHAT);
	expect(ids(history)).toEqual([]);
});
