import { describe, expect, it } from "vitest";
import type { AgentSessionsAnswer } from "../../../../src/domain/agent-sessions-view.ts";
import type { ImportedHistory } from "../../../../src/local-sessions/import-items.ts";
import type { SessionRef } from "../../../../src/local-sessions/types.ts";
import {
	createSessionImporter,
	importedChatId,
} from "./agent-session-import.ts";

type State = "pending" | "missing" | "ready";
const key = (n: number) => `k${String(n).padStart(3, "0")}`.padEnd(24, "x");
const sessionRow = (n: number, updatedAt = 1_000_000 - n) => ({
	agent: "claude" as const,
	id: key(n),
	title: `Title ${n}`,
	folder: "/work/app",
	display: "~/app",
	branch: null,
	messages: 4,
	updatedAt,
});

function setup(options: {
	count: number;
	ready?: number[];
	corrupt?: number[];
	grown?: Map<number, number>;
	excluded?: number[];
	refreshAnswer?: "written" | "unchanged" | "continued" | "absent";
}) {
	const states = new Map<string, State>();
	for (const n of options.ready ?? [])
		states.set(importedChatId(key(n)), "ready");
	const answer: AgentSessionsAnswer = {
		sessions: Array.from({ length: options.count }, (_, n) =>
			sessionRow(n, options.grown?.get(n)),
		),
		problems: [],
		withoutFolder: 0,
		truncated: false,
	};
	const stubbed: string[] = [];
	const filled: string[] = [];
	const refreshed: { chatId: string; originalUpdatedAt: number }[] = [];
	/** The moment each write says its history was read. */
	const readAts: (number | undefined)[] = [];
	const reads: number[] = [];
	let release: (() => void) | null = null;
	let hold = false;
	const importer = createSessionImporter({
		list: async () => answer,
		ref: (id) =>
			({
				tool: "claude",
				id,
				location: id,
				cwd: "/w",
			}) as unknown as SessionRef,
		read: async (ref) => {
			const n = Number(String(ref.id).slice(1, 4));
			reads.push(n);
			if (hold) await new Promise<void>((resolve) => (release = resolve));
			if (options.corrupt?.includes(n)) throw new Error("bad");
			return {
				items: [],
				messages: [],
				title: `T${n}`,
				messageCount: 1,
				leftOutEvents: 0,
				trimmedForModel: false,
			} as unknown as ImportedHistory;
		},
		states: async (ids) =>
			new Map(
				ids.flatMap((id) => (states.has(id) ? [[id, states.get(id)]] : [])),
			) as Map<string, State>,
		stubs: async (batch) => {
			for (const stub of batch) {
				if (states.has(stub.chatId)) continue;
				states.set(stub.chatId, "pending");
				stubbed.push(stub.sessionKey);
			}
		},
		history: async (input) => {
			readAts.push(input.readAt);
			states.set(input.chatId, "ready");
			filled.push(input.chatId);
			return "written";
		},
		missing: async (chatId) => {
			states.set(chatId, "missing");
		},
		exclude: (sessionKey) =>
			(options.excluded ?? []).some((n) => key(n) === sessionKey),
		refreshHistory: async (input) => {
			readAts.push(input.readAt);
			refreshed.push({
				chatId: input.chatId,
				originalUpdatedAt: input.originalUpdatedAt,
			});
			return options.refreshAnswer ?? "written";
		},
		concurrency: 2,
		yieldNow: async () => undefined,
		persist: { load: () => false, save: () => undefined },
		now: () => 7_777,
	});
	return {
		importer,
		readAts,
		states,
		stubbed,
		filled,
		refreshed,
		reads,
		holdReads: () => {
			hold = true;
		},
		releaseReads: () => {
			hold = false;
			release?.();
		},
	};
}

describe("the automatic sync's pass", () => {
	it("lists only the new sessions it was given and fills their histories", async () => {
		const t = setup({ count: 5, ready: [3, 4] });
		const result = await t.importer.sync({
			add: [key(0), key(1)],
			refresh: [],
		});
		expect(t.stubbed).toEqual([key(0), key(1)]);
		expect(t.filled.sort()).toEqual(
			[importedChatId(key(0)), importedChatId(key(1))].sort(),
		);
		expect(result).toEqual({ added: 2, refreshed: 0, skipped: 0 });
		// Session 2 is new too but was not in this pass: left for the next plan (or the cap).
		expect(t.stubbed).not.toContain(key(2));
	});
	it("refreshes the chats whose original grew, in place", async () => {
		const t = setup({
			count: 3,
			ready: [0, 1, 2],
			grown: new Map([[1, 2_000_000]]),
		});
		const result = await t.importer.sync({ add: [], refresh: [key(1)] });
		expect(t.refreshed).toEqual([
			{ chatId: importedChatId(key(1)), originalUpdatedAt: 2_000_000 },
		]);
		expect(t.stubbed).toEqual([]);
		expect(result.refreshed).toBe(1);
	});
	it("refreshes a session's second chat from the same original, by its own chat id", async () => {
		const t = setup({
			count: 3,
			ready: [0, 1, 2],
			grown: new Map([[1, 2_000_000]]),
		});
		const result = await t.importer.sync({
			add: [],
			refresh: [],
			refreshCopies: [{ session: key(1), chatId: "second-chat" }],
		});
		expect(t.refreshed).toEqual([
			{ chatId: "second-chat", originalUpdatedAt: 2_000_000 },
		]);
		expect(t.reads).toEqual([1]);
		expect(t.stubbed).toEqual([]);
		expect(result.refreshed).toBe(1);
	});
	it("says when each history was read (taken before the read), so a chat is never behind its own content", async () => {
		const t = setup({
			count: 2,
			ready: [1],
			grown: new Map([[1, 2_000_000]]),
		});
		await t.importer.sync({ add: [key(0)], refresh: [key(1)] });
		expect(t.readAts).toEqual([7_777, 7_777]);
	});
	it("counts a chat the person continued as untouched, not refreshed", async () => {
		const t = setup({ count: 2, ready: [0, 1], refreshAnswer: "continued" });
		const result = await t.importer.sync({ add: [], refresh: [key(0)] });
		expect(result.refreshed).toBe(0);
		expect(result.skipped).toBe(0);
	});
	it("skips and counts a corrupt session, and does not read the unreadable ones again by itself", async () => {
		const t = setup({ count: 3, corrupt: [1] });
		const first = await t.importer.sync({
			add: [key(0), key(1), key(2)],
			refresh: [],
		});
		expect(first.skipped).toBe(1);
		expect(t.states.get(importedChatId(key(1)))).toBe("missing");
		const readsBefore = t.reads.filter((n) => n === 1).length;
		await t.importer.sync({ add: [], refresh: [] });
		expect(t.reads.filter((n) => n === 1).length).toBe(readsBefore);
	});
	it("never lists a session the person removed, in a pass or in a manual import", async () => {
		const t = setup({ count: 3, excluded: [1] });
		await t.importer.sync({ add: [key(0), key(1), key(2)], refresh: [] });
		expect(t.stubbed).toEqual([key(0), key(2)]);
		await t.importer.start();
		await t.importer.whenIdle();
		expect(t.stubbed).not.toContain(key(1));
	});
	it("is idempotent: the same pass twice lists nothing new", async () => {
		const t = setup({ count: 2 });
		await t.importer.sync({ add: [key(0), key(1)], refresh: [] });
		const again = await t.importer.sync({ add: [key(0), key(1)], refresh: [] });
		expect(again.added).toBe(0);
		expect(t.stubbed).toHaveLength(2);
	});
	it("is one job queue: a manual import asked for during a pass runs after it, once", async () => {
		const t = setup({ count: 4 });
		t.holdReads();
		const pass = t.importer.sync({ add: [key(0)], refresh: [] });
		await new Promise((resolve) => setTimeout(resolve, 10));
		const status = await t.importer.start();
		expect(status.phase).toBe("running");
		t.releaseReads();
		await pass;
		await new Promise((resolve) => setTimeout(resolve, 20));
		t.releaseReads();
		await t.importer.whenIdle();
		await new Promise((resolve) => setTimeout(resolve, 20));
		await t.importer.whenIdle();
		// The manual import listed the rest, and nothing was listed twice.
		expect(new Set(t.stubbed).size).toBe(t.stubbed.length);
		expect(t.stubbed.sort()).toEqual([key(0), key(1), key(2), key(3)]);
	});
	it("a second pass waits for the first instead of racing it", async () => {
		const t = setup({ count: 3 });
		t.holdReads();
		const a = t.importer.sync({ add: [key(0)], refresh: [] });
		await new Promise((resolve) => setTimeout(resolve, 10));
		const b = t.importer.sync({ add: [key(1)], refresh: [] });
		await new Promise((resolve) => setTimeout(resolve, 10));
		t.releaseReads();
		await a;
		await new Promise((resolve) => setTimeout(resolve, 10));
		t.releaseReads();
		await b;
		expect(t.stubbed.sort()).toEqual([key(0), key(1)]);
	});
});
