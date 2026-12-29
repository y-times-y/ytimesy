import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import { ChatStore } from "./store.ts";

/**
 * The Usage tab's local part: the tokens of chats this computer alone holds,
 * per day and model, and never a chat the server already counts.
 */
let dir: string;
let store: ChatStore;
const KEY = crypto.randomBytes(32);
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-usage-"));
	store = ChatStore.open(dir, KEY);
});
afterEach(() => {
	store.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

const usage = (input: number | null, output: number | null, cache = 0) => ({
	inputTokens: input,
	outputTokens: output,
	uncachedInputTokens: null,
	cacheReadTokens: cache,
	cacheWriteTokens: null,
});
const turn = (
	chatId: string,
	n: number,
	apiUsage: unknown,
	modelId?: string,
) => {
	const items = [
		{ kind: "userMessage", id: `${chatId}-u${n}`, text: "hi", apiUsage },
		{ kind: "agentMessage", id: `${chatId}-a${n}`, text: "ok" },
	] as unknown as SessionItem[];
	store.receiveTurn({
		chatId,
		turnId: `${chatId}-t${n}`,
		epoch: "e",
		fromId: items[0]?.id ?? null,
		items: [items[0] as SessionItem],
		messages: [{ role: "user", content: "hi" }],
		messagesFrom: 0,
		...(modelId ? { modelId } : {}),
	});
	store.finalizeTurn({
		chatId,
		turnId: `${chatId}-t${n}`,
		state: "completed",
		fromId: items[0]?.id ?? null,
		items,
	});
};

it("sums the tokens of local-only chats per day and model", () => {
	turn("c1", 1, usage(100, 20, 40));
	store.setChatMeta("c1", {
		localOnly: true,
		route: { modelId: "gpt-5.5", revision: "r" },
	});
	turn("c1", 2, usage(10, 5));
	turn("c1", 3, usage(null, null));
	const [row, ...rest] = store.localOnlyUsage();
	expect(rest).toEqual([]);
	expect(row).toMatchObject({
		modelId: "gpt-5.5",
		turns: 3,
		unknownTurns: 1,
		inputTokens: 110,
		outputTokens: 25,
		cacheReadTokens: 40,
	});
	expect(row?.day).toBe(new Date().toISOString().slice(0, 10));
});

it("leaves out a chat the server holds, so nothing counts twice", () => {
	// A computer chat registered with the server: its finalize already reached the rollup.
	turn("held", 1, usage(500, 50));
	store.setChatMeta("held", {
		route: { modelId: "gpt-5.5", revision: "r" },
	});
	turn("moved", 1, usage(700, 70));
	store.setChatMeta("moved", {
		localOnly: true,
		movedToCloud: true,
		route: { modelId: "gpt-5.5", revision: "r" },
	});
	expect(store.localOnlyUsage()).toEqual([]);
});

it("counts each turn under the model it ran on when the chat switched models", () => {
	turn("sw", 1, usage(100, 10), "gpt-5.5");
	turn("sw", 2, usage(200, 20), "claude-opus-5-5");
	turn("sw", 3, usage(300, 30));
	store.setChatMeta("sw", {
		localOnly: true,
		route: { modelId: "claude-opus-5-5", revision: "r" },
	});
	const byModel = Object.fromEntries(
		store.localOnlyUsage().map((r) => [r.modelId, r.inputTokens]),
	);
	// Turn 3 predates nothing: it has no model kept, so it takes the chat's last route.
	expect(byModel).toEqual({ "gpt-5.5": 100, "claude-opus-5-5": 500 });
});

it("counts a turn whose route reported no token count as a turn with tokens not reported", () => {
	// A plan login's turn can end with no usage on its message.
	turn("plan", 1, undefined, "claude-opus-5-5");
	turn("plan", 2, usage(40, 4), "claude-opus-5-5");
	store.setChatMeta("plan", {
		localOnly: true,
		route: { modelId: "claude-opus-5-5", revision: "r" },
	});
	const [row] = store.localOnlyUsage();
	expect(row).toMatchObject({
		turns: 2,
		unknownTurns: 1,
		inputTokens: 40,
		outputTokens: 4,
	});
});

it("does not count an imported session's messages as turns that ran here", () => {
	store.importHistory({
		chatId: "imp",
		turnId: "import-imp",
		items: [
			{ kind: "userMessage", id: "i0", text: "old question" },
			{ kind: "agentMessage", id: "i1", text: "old answer" },
		] as never,
		messages: [{ role: "user", content: "old question" }],
		title: "Imported",
		source: "Claude Code",
		folder: "/work/app",
	});
	store.setChatMeta("imp", { localOnly: true });
	expect(store.localOnlyUsage()).toEqual([]);
});

it("leaves out a turn that is still running, then counts it with its tokens once it ends", () => {
	// A Super agent's wake runs while the person opens the Usage tab: it has no count yet, which is not "not reported".
	turn("live", 1, usage(40, 4), "claude-opus-5-5");
	store.setChatMeta("live", {
		localOnly: true,
		route: { modelId: "claude-opus-5-5", revision: "r" },
	});
	const asked = {
		kind: "userMessage",
		id: "live-u2",
		text: "hi",
	} as unknown as SessionItem;
	store.receiveTurn({
		chatId: "live",
		turnId: "live-t2",
		epoch: "e",
		fromId: "live-u2",
		items: [asked],
		messages: [{ role: "user", content: "hi" }],
		messagesFrom: 0,
		modelId: "claude-opus-5-5",
	});
	expect(store.localOnlyUsage()).toMatchObject([
		{ turns: 1, unknownTurns: 0, inputTokens: 40 },
	]);
	store.finalizeTurn({
		chatId: "live",
		turnId: "live-t2",
		state: "completed",
		fromId: "live-u2",
		items: [{ ...asked, apiUsage: usage(60, 6) } as unknown as SessionItem],
	});
	expect(store.localOnlyUsage()).toMatchObject([
		{ turns: 2, unknownTurns: 0, inputTokens: 100 },
	]);
});

/** A turn that went on with another plan's model: what each part used, and a message sent into it afterwards. */
const switched = (
	chatId: string,
	input: { before?: unknown; total: unknown; later?: unknown },
) => {
	const items = [
		{
			kind: "userMessage",
			id: `${chatId}-u`,
			text: "hi",
			apiUsage: input.total,
		},
		{
			kind: "modelSwitch",
			id: `${chatId}-t:switch-1`,
			state: "switched",
			message: "moved",
			reason: "usage-limit",
			from: { model: "Opus", connection: "Claude plan" },
			to: { model: "GPT", connection: "ChatGPT plan", key: "codex|gpt-6.3" },
			...(input.before ? { usageBefore: input.before } : {}),
		},
		...(input.later
			? [
					{
						kind: "userMessage",
						id: `${chatId}-u2`,
						text: "also",
						apiUsage: input.later,
					},
				]
			: []),
	] as unknown as SessionItem[];
	store.receiveTurn({
		chatId,
		turnId: `${chatId}-t`,
		epoch: "e",
		fromId: items[0]?.id ?? null,
		items: [items[0] as SessionItem],
		messages: [{ role: "user", content: "hi" }],
		messagesFrom: 0,
		modelId: "claude-opus-5-6",
	});
	store.finalizeTurn({
		chatId,
		turnId: `${chatId}-t`,
		state: "completed",
		fromId: items[0]?.id ?? null,
		items,
	});
	store.setChatMeta(chatId, { localOnly: true });
	return Object.fromEntries(
		store
			.localOnlyUsage()
			.map((row) => [
				row.modelId,
				[row.turns, row.inputTokens, row.outputTokens, row.cacheReadTokens],
			]),
	);
};

it("splits a turn that went on with another plan between the two models, and counts it once", () => {
	expect(
		switched("mid", { before: usage(100, 10, 60), total: usage(350, 40, 90) }),
	).toEqual({
		"claude-opus-5-6": [0, 100, 10, 60],
		"gpt-6.3": [1, 250, 30, 30],
	});
});

it("gives the whole turn to the second model when the first did nothing", () => {
	expect(switched("none", { total: usage(350, 40, 90) })).toEqual({
		"gpt-6.3": [1, 350, 40, 90],
	});
});

it("counts a message sent after the switch under the model that answered it", () => {
	const rows = switched("steer", {
		before: usage(100, 10),
		total: usage(100, 10),
		later: usage(200, 20),
	});
	expect(rows["claude-opus-5-6"]?.[1]).toBe(100);
	expect(rows["gpt-6.3"]?.[1]).toBe(200);
});
