import { describe, expect, it, vi } from "vitest";
import type { AgentSessionsAnswer } from "../../../../src/domain/agent-sessions-view.ts";
import type { SessionCopies } from "./session-copies-core.ts";
import { createSessionSync } from "./session-sync.ts";
import {
	CHECK_EVERY_MS,
	type FileIndex,
	type SyncChatInfo,
} from "./session-sync-core.ts";

const chatIdOf = (key: string) => `chat-${key}`;
const row = (id: string, updatedAt: number) => ({
	agent: "claude" as const,
	id,
	title: id,
	folder: "/w",
	display: "~/w",
	branch: null,
	messages: 2,
	updatedAt,
});

function setup(
	options: {
		saved?: object;
		sessions?: { id: string; updatedAt: number }[];
		chats?: Record<string, Partial<SyncChatInfo>>;
		/** Second chats, by session key. */
		copies?: Record<string, SessionCopies>;
		conditions?: Partial<{
			localActive: boolean;
			onBattery: boolean;
			constrained: boolean;
		}>;
	} = {},
) {
	let clock = 10_000_000;
	let files: FileIndex = { a: [1, 1] };
	let sessions = options.sessions ?? [];
	const chats = new Map<string, SyncChatInfo>(
		Object.entries(options.chats ?? {}).map(([key, value]) => [
			chatIdOf(key),
			{
				state: "ready",
				originalUpdatedAt: 100,
				untouched: true,
				...value,
			} as SyncChatInfo,
		]),
	);
	let saved: string | null = options.saved
		? JSON.stringify(options.saved)
		: null;
	const conditions = {
		localActive: true,
		onBattery: false,
		constrained: false,
		...options.conditions,
	};
	const runs: {
		add: readonly string[];
		refresh: readonly string[];
		refreshCopies?: readonly { session: string; chatId: string }[];
	}[] = [];
	const lists = vi.fn(
		async (): Promise<AgentSessionsAnswer> => ({
			sessions: sessions.map((s) => row(s.id, s.updatedAt)),
			problems: [],
			withoutFolder: 0,
			truncated: false,
		}),
	);
	const snapshot = vi.fn(async () => files);
	let failRun = false;
	let storeOff = false;
	const sync = createSessionSync({
		loadState: () => saved,
		saveState: (text) => {
			saved = text;
		},
		snapshot,
		listFresh: lists,
		chatIdOf,
		...(options.copies
			? { copies: async () => new Map(Object.entries(options.copies ?? {})) }
			: {}),
		syncInfo: async (ids) => {
			if (storeOff) throw new Error("store off");
			return new Map(
				ids.flatMap((id) => (chats.has(id) ? [[id, chats.get(id)]] : [])),
			) as Map<string, SyncChatInfo>;
		},
		run: async (scope) => {
			if (failRun) throw new Error("quit");
			runs.push(scope);
			for (const key of scope.add)
				chats.set(chatIdOf(key), {
					state: "ready",
					originalUpdatedAt: 100,
					untouched: true,
				});
			return {
				added: scope.add.length,
				refreshed: scope.refresh.length + (scope.refreshCopies?.length ?? 0),
				skipped: 0,
			};
		},
		now: () => clock,
		conditions: () => conditions,
	});
	return {
		sync,
		runs,
		lists,
		snapshot,
		chats,
		conditions,
		saved: () => JSON.parse(saved ?? "{}"),
		advance: (ms: number) => {
			clock += ms;
		},
		setFiles: (next: FileIndex) => {
			files = next;
		},
		setSessions: (next: { id: string; updatedAt: number }[]) => {
			sessions = next;
		},
		storeOff: () => {
			storeOff = true;
		},
		failNextRun: () => {
			failRun = true;
		},
	};
}

const ON = { enabled: true, index: { a: [1, 1] } };

describe("consent: on after the first import, never before", () => {
	it("does nothing until a first import finished", async () => {
		const t = setup({ sessions: [{ id: "n", updatedAt: 5 }] });
		expect(await t.sync.check("start", true)).toMatchObject({
			ran: false,
			why: "off",
		});
		expect(t.snapshot).not.toHaveBeenCalled();
		expect(t.runs).toEqual([]);
	});
	it("turns on when the first import finishes, remembering what is already chats", async () => {
		const t = setup({
			sessions: [{ id: "x", updatedAt: 5 }],
			chats: { x: {} },
		});
		await t.sync.firstImportFinished();
		expect(t.sync.status().enabled).toBe(true);
		expect(t.saved().seen).toEqual(["x"]);
		expect(t.saved().index).toEqual({ a: [1, 1] });
	});
	it("stays off when the person skipped the first import (never asked to finish)", async () => {
		const t = setup({ sessions: [{ id: "n", updatedAt: 5 }] });
		await t.sync.check("tick", true);
		expect(t.sync.status().enabled).toBeNull();
	});
	it("a finished import does not flip a choice the person already made", async () => {
		const t = setup({ saved: { enabled: false } });
		await t.sync.firstImportFinished();
		expect(t.sync.status().enabled).toBe(false);
	});
	it("needs local storage, like the import", async () => {
		const t = setup({ saved: ON, conditions: { localActive: false } });
		expect(await t.sync.check("start", true)).toMatchObject({ why: "storage" });
	});
	it("pauses while hidden", async () => {
		const t = setup({ saved: ON });
		expect(await t.sync.check("tick", false)).toMatchObject({ why: "hidden" });
	});
});

describe("a check", () => {
	it("is cheap when nothing changed: the files are compared and the list is not read", async () => {
		const t = setup({ saved: ON });
		t.advance(CHECK_EVERY_MS);
		expect(await t.sync.check("tick", true)).toEqual({ ran: true });
		expect(t.lists).not.toHaveBeenCalled();
		expect(t.sync.status().lastCheckedAt).not.toBeNull();
	});
	it("brings in a new session once, and marks the files looked at", async () => {
		const t = setup({ saved: ON, sessions: [{ id: "new", updatedAt: 500 }] });
		t.setFiles({ a: [1, 1], b: [2, 2] });
		t.advance(CHECK_EVERY_MS);
		await t.sync.check("tick", true);
		expect(t.runs).toEqual([{ add: ["new"], refresh: [] }]);
		expect(t.sync.status()).toMatchObject({ lastNew: 1 });
		expect(t.saved().autoImported).toBe(1);
		t.advance(CHECK_EVERY_MS);
		await t.sync.check("tick", true);
		expect(t.runs).toHaveLength(1);
		expect(t.lists).toHaveBeenCalledTimes(1);
	});
	it("refreshes an untouched second chat of a continued session and counts it", async () => {
		const t = setup({
			saved: ON,
			sessions: [{ id: "s", updatedAt: 900 }],
			chats: { s: { untouched: false } },
			copies: {
				s: {
					made: {
						chatId: "second",
						state: "ready",
						originalUpdatedAt: 500,
						untouched: true,
					},
				},
			},
		});
		t.setFiles({ a: [2, 2] });
		await t.sync.check("manual", true);
		expect(t.runs).toEqual([
			{
				add: [],
				refresh: [],
				refreshCopies: [{ session: "s", chatId: "second" }],
			},
		]);
		expect(t.sync.status().lastRefreshed).toBe(1);
		expect(t.saved().tombstones).toEqual([]);
	});
	it("refreshes a grown, never-continued chat and leaves a continued one alone", async () => {
		const t = setup({
			saved: ON,
			sessions: [
				{ id: "grown", updatedAt: 900 },
				{ id: "mine", updatedAt: 900 },
			],
			chats: { grown: {}, mine: { untouched: false } },
		});
		t.setFiles({ a: [1, 2] });
		t.advance(CHECK_EVERY_MS);
		await t.sync.check("tick", true);
		expect(t.runs).toEqual([{ add: [], refresh: ["grown"] }]);
		expect(t.sync.status()).toMatchObject({ lastNew: 0, lastRefreshed: 1 });
	});
	it("never brings back a chat that is gone, even as its original keeps growing", async () => {
		const t = setup({
			saved: { ...ON, seen: ["gone"] },
			sessions: [{ id: "gone", updatedAt: 900 }],
		});
		t.setFiles({ a: [1, 2] });
		t.advance(CHECK_EVERY_MS);
		await t.sync.check("tick", true);
		expect(t.runs).toEqual([]);
		expect(t.saved().tombstones).toEqual(["gone"]);
		t.setFiles({ a: [1, 3] });
		t.advance(CHECK_EVERY_MS);
		await t.sync.check("tick", true);
		expect(t.runs).toEqual([]);
	});
	it("holds the cap: no more than 1000 automatically brought in chats", async () => {
		const t = setup({
			saved: { ...ON, autoImported: 999 },
			sessions: [
				{ id: "n1", updatedAt: 3 },
				{ id: "n2", updatedAt: 2 },
			],
		});
		t.setFiles({ a: [1, 2] });
		t.advance(CHECK_EVERY_MS);
		await t.sync.check("tick", true);
		expect(t.runs).toEqual([{ add: ["n1"], refresh: [] }]);
		expect(t.saved().autoImported).toBe(1000);
	});
	it("a store that cannot answer stops the check: nothing is taken for removed", async () => {
		const t = setup({
			saved: { ...ON, seen: ["x"] },
			sessions: [{ id: "x", updatedAt: 900 }],
		});
		t.setFiles({ a: [1, 2] });
		t.storeOff();
		t.advance(CHECK_EVERY_MS);
		await t.sync.check("tick", true);
		expect(t.saved().tombstones ?? []).toEqual([]);
		expect(t.runs).toEqual([]);
	});
	it("a pass cut off by a quit leaves the files unmarked, so the next check does it again", async () => {
		const t = setup({ saved: ON, sessions: [{ id: "new", updatedAt: 500 }] });
		t.setFiles({ a: [1, 1], b: [2, 2] });
		t.failNextRun();
		t.advance(CHECK_EVERY_MS);
		await t.sync.check("tick", true);
		expect(t.saved().index).toEqual({ a: [1, 1] });
	});
	it("does not start a second check while one runs", async () => {
		const t = setup({ saved: ON, sessions: [{ id: "new", updatedAt: 500 }] });
		t.setFiles({ a: [1, 1], b: [2, 2] });
		t.advance(CHECK_EVERY_MS);
		const first = t.sync.check("tick", true);
		const second = await t.sync.check("manual", true);
		expect(second).toMatchObject({ ran: false, why: "busy" });
		await first;
		expect(t.runs).toHaveLength(1);
	});
	it("does not look more than every 20 seconds on focus", async () => {
		const t = setup({ saved: { ...ON, lastCheckedAt: 10_000_000 - 5_000 } });
		expect(await t.sync.check("focus", true)).toMatchObject({ why: "recent" });
	});
});

describe("turning it on by hand", () => {
	it("looks at once and copies what is not here yet", async () => {
		const t = setup({ sessions: [{ id: "old", updatedAt: 5 }] });
		await t.sync.setEnabled(true);
		await t.sync.whenIdle();
		expect(t.sync.status().enabled).toBe(true);
		expect(t.runs).toEqual([{ add: ["old"], refresh: [] }]);
	});
	it("turning it off stops every later check", async () => {
		const t = setup({ saved: ON });
		await t.sync.setEnabled(false);
		t.advance(CHECK_EVERY_MS);
		expect(await t.sync.check("tick", true)).toMatchObject({ why: "off" });
		expect(t.saved().enabled).toBe(false);
	});
});
