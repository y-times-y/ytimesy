import { describe, expect, it } from "vitest";
import { lastCheckedLine } from "../../../../src/domain/session-sync-view.ts";
import {
	AUTO_IMPORT_CAP,
	BATTERY_CHECK_EVERY_MS,
	CHECK_EVERY_MS,
	type CheckGate,
	diffIndex,
	EMPTY_SYNC_STATE,
	MIN_GAP_MS,
	parseSyncState,
	pathKey,
	planSync,
	type SyncChatInfo,
	shouldCheck,
} from "./session-sync-core.ts";

const gate = (over: Partial<CheckGate> = {}): CheckGate => ({
	enabled: true,
	localActive: true,
	visible: true,
	onBattery: false,
	constrained: false,
	trigger: "tick",
	lastCheckedAt: 0,
	now: CHECK_EVERY_MS,
	...over,
});

describe("shouldCheck", () => {
	it("is off until the person has finished a first import, and when they turned it off", () => {
		expect(shouldCheck(gate({ enabled: null }))).toEqual({
			run: false,
			why: "off",
		});
		expect(shouldCheck(gate({ enabled: false, trigger: "manual" }))).toEqual({
			run: false,
			why: "off",
		});
	});
	it("needs local storage, the same gate as the import", () => {
		expect(shouldCheck(gate({ localActive: false }))).toEqual({
			run: false,
			why: "storage",
		});
	});
	it("pauses while the window is hidden or minimized, even for focus and start", () => {
		for (const trigger of ["tick", "focus", "start"] as const)
			expect(shouldCheck(gate({ visible: false, trigger }))).toEqual({
				run: false,
				why: "hidden",
			});
	});
	it("ticks every three minutes, and not before", () => {
		expect(shouldCheck(gate({ now: CHECK_EVERY_MS - 10_000 }))).toEqual({
			run: false,
			why: "not-due",
		});
		expect(shouldCheck(gate({ now: CHECK_EVERY_MS - 2_000 }))).toEqual({
			run: true,
		});
	});
	it("slows the timer on battery power and stops it when the system is constrained", () => {
		expect(shouldCheck(gate({ onBattery: true }))).toEqual({
			run: false,
			why: "not-due",
		});
		expect(
			shouldCheck(gate({ onBattery: true, now: BATTERY_CHECK_EVERY_MS })),
		).toEqual({ run: true });
		expect(
			shouldCheck(gate({ constrained: true, now: CHECK_EVERY_MS * 10 })),
		).toEqual({ run: false, why: "constrained" });
	});
	it("checks at start and on focus unless it just looked", () => {
		expect(
			shouldCheck(gate({ trigger: "focus", lastCheckedAt: null })),
		).toEqual({ run: true });
		expect(
			shouldCheck(gate({ trigger: "focus", now: MIN_GAP_MS - 1 })),
		).toEqual({ run: false, why: "recent" });
		expect(shouldCheck(gate({ trigger: "start", now: MIN_GAP_MS }))).toEqual({
			run: true,
		});
	});
	it("lets the person's own check run on battery and when recent", () => {
		expect(
			shouldCheck(
				gate({ trigger: "manual", onBattery: true, constrained: true, now: 1 }),
			),
		).toEqual({ run: true });
	});
});

describe("diffIndex", () => {
	const a = { x: [1, 10], y: [2, 20] } as const;
	it("sees nothing when nothing changed", () => {
		expect(diffIndex(a, { ...a }).same).toBe(true);
	});
	it("counts added, grown and removed files", () => {
		const next = { x: [1, 99], z: [3, 1] } as const;
		expect(diffIndex(a, next)).toEqual({
			added: 1,
			changed: 1,
			removed: 1,
			same: false,
		});
	});
	it("treats a new modified time with the same size as a change", () => {
		expect(diffIndex(a, { x: [5, 10], y: [2, 20] }).changed).toBe(1);
	});
	it("keys by a hash that does not hold the path", () => {
		const key = pathKey("/Users/someone/.claude/projects/p/s.jsonl");
		expect(key).toMatch(/^[0-9a-f]{16}$/);
		expect(key).not.toContain("someone");
	});
});

describe("parseSyncState", () => {
	it("starts empty for nothing, damage or a stranger's file", () => {
		expect(parseSyncState(null)).toEqual(EMPTY_SYNC_STATE);
		expect(parseSyncState("{nope")).toEqual(EMPTY_SYNC_STATE);
		expect(parseSyncState("[1]").enabled).toBeNull();
	});
	it("keeps what is valid and drops what is not", () => {
		const state = parseSyncState(
			JSON.stringify({
				enabled: true,
				index: { a: [1, 2], b: "bad", c: [1] },
				seen: ["k", 3],
				tombstones: ["t"],
				autoImported: -4,
				lastCheckedAt: 12,
			}),
		);
		expect(state.enabled).toBe(true);
		expect(state.index).toEqual({ a: [1, 2] });
		expect(state.seen).toEqual(["k"]);
		expect(state.tombstones).toEqual(["t"]);
		expect(state.autoImported).toBe(0);
		expect(state.lastCheckedAt).toBe(12);
	});
});

describe("planSync", () => {
	const chatIdOf = (key: string) => `chat-${key}`;
	const base = {
		chatIdOf,
		seen: new Set<string>(),
		tombstones: new Set<string>(),
		autoImported: 0,
	};
	const info = (entries: Record<string, Partial<SyncChatInfo>>) =>
		new Map(
			Object.entries(entries).map(([key, value]) => [
				chatIdOf(key),
				{
					state: "ready",
					originalUpdatedAt: 100,
					untouched: true,
					...value,
				} as SyncChatInfo,
			]),
		);

	it("adds a new session, newest first, and leaves a known one alone", () => {
		const plan = planSync({
			...base,
			sessions: [
				{ id: "n2", updatedAt: 300 },
				{ id: "old", updatedAt: 100 },
				{ id: "n1", updatedAt: 200 },
			],
			info: info({ old: {} }),
		});
		expect(plan.add).toEqual(["n2", "n1"]);
		expect(plan.refresh).toEqual([]);
		expect(plan.nowSeen).toEqual(["old"]);
	});
	it("never brings back a chat that is gone from the store, and remembers it", () => {
		const plan = planSync({
			...base,
			seen: new Set(["gone"]),
			sessions: [{ id: "gone", updatedAt: 999 }],
			info: info({}),
		});
		expect(plan.add).toEqual([]);
		expect(plan.newTombstones).toEqual(["gone"]);
	});
	it("keeps a recorded tombstone even when the session grows", () => {
		const plan = planSync({
			...base,
			tombstones: new Set(["gone"]),
			sessions: [{ id: "gone", updatedAt: 999 }],
			info: info({}),
		});
		expect(plan).toMatchObject({ add: [], newTombstones: [], refresh: [] });
	});
	it("refreshes an untouched chat whose original grew", () => {
		const plan = planSync({
			...base,
			sessions: [{ id: "a", updatedAt: 500 }],
			info: info({ a: { originalUpdatedAt: 100 } }),
		});
		expect(plan.refresh).toEqual(["a"]);
	});
	it("does not touch a chat the person continued here, and says nothing", () => {
		const plan = planSync({
			...base,
			sessions: [{ id: "a", updatedAt: 500 }],
			info: info({ a: { untouched: false } }),
		});
		expect(plan).toMatchObject({ add: [], refresh: [], newTombstones: [] });
	});
	it("does not refresh a chat still loading its history or one that did not change", () => {
		const plan = planSync({
			...base,
			sessions: [
				{ id: "p", updatedAt: 500 },
				{ id: "s", updatedAt: 100 },
			],
			info: info({ p: { state: "pending" }, s: {} }),
		});
		expect(plan.refresh).toEqual([]);
	});
	it("refreshes an untouched second chat of a continued session, and never the continued one", () => {
		const plan = planSync({
			...base,
			sessions: [
				{ id: "a", updatedAt: 900 },
				{ id: "b", updatedAt: 900 },
				{ id: "c", updatedAt: 500 },
			],
			info: info({
				a: { untouched: false },
				b: { untouched: false },
				c: { untouched: false },
			}),
			copies: new Map([
				[
					"a",
					{
						made: {
							chatId: "second-a",
							state: "ready",
							originalUpdatedAt: 500,
							untouched: true,
						},
					},
				],
				// Continued too: the person's, left as it is.
				[
					"b",
					{
						made: {
							chatId: "second-b",
							state: "ready",
							originalUpdatedAt: 500,
							untouched: false,
						},
					},
				],
				// As new as the original: nothing to read.
				[
					"c",
					{
						made: {
							chatId: "second-c",
							state: "ready",
							originalUpdatedAt: 500,
							untouched: true,
						},
					},
				],
			]),
		});
		expect(plan.refreshCopies).toEqual([{ session: "a", chatId: "second-a" }]);
		expect(plan.refresh).toEqual([]);
		expect(plan.add).toEqual([]);
	});
	it("never reads a second chat again once the person put it away", () => {
		const plan = planSync({
			...base,
			sessions: [{ id: "a", updatedAt: 900 }],
			info: info({ a: { untouched: false } }),
			copies: new Map([
				[
					"a",
					{
						made: {
							chatId: "second-a",
							state: "ready",
							originalUpdatedAt: 500,
							untouched: true,
							hidden: true,
						},
					},
				],
			]),
		});
		expect(plan.refreshCopies).toEqual([]);
	});
	it("a second chat never decides whether its session is new, removed or seen", () => {
		const second = {
			chatId: "second",
			state: "ready" as const,
			originalUpdatedAt: 100,
			untouched: true,
		};
		const plan = planSync({
			...base,
			seen: new Set(["gone"]),
			tombstones: new Set(["dead"]),
			sessions: [
				{ id: "gone", updatedAt: 900 },
				{ id: "dead", updatedAt: 900 },
			],
			info: info({}),
			copies: new Map([
				["gone", { made: second }],
				["dead", { made: second }],
			]),
		});
		expect(plan).toMatchObject({
			add: [],
			refresh: [],
			refreshCopies: [],
			newTombstones: ["gone"],
			nowSeen: [],
		});
	});
	it("stops at the cap of automatically imported chats", () => {
		const sessions = Array.from({ length: 5 }, (_, i) => ({
			id: `n${i}`,
			updatedAt: 1000 - i,
		}));
		const plan = planSync({
			...base,
			autoImported: AUTO_IMPORT_CAP - 2,
			sessions,
			info: info({}),
		});
		expect(plan.add).toEqual(["n0", "n1"]);
		expect(plan.overCap).toBe(3);
		expect(
			planSync({
				...base,
				autoImported: AUTO_IMPORT_CAP,
				sessions,
				info: info({}),
			}).add,
		).toEqual([]);
	});
});

describe("lastCheckedLine", () => {
	const at = 1_000_000;
	it("says nothing before the first check", () => {
		expect(
			lastCheckedLine(
				{ lastCheckedAt: null, lastNew: 0, lastRefreshed: 0 },
				at,
			),
		).toBeNull();
	});
	it("reads like the Settings line", () => {
		expect(
			lastCheckedLine(
				{ lastCheckedAt: at - 120_000, lastNew: 3, lastRefreshed: 0 },
				at,
			),
		).toBe("Last checked 2 minutes ago, 3 new");
		expect(
			lastCheckedLine(
				{ lastCheckedAt: at - 5_000, lastNew: 0, lastRefreshed: 0 },
				at,
			),
		).toBe("Last checked just now");
		expect(
			lastCheckedLine(
				{ lastCheckedAt: at - 7_300_000, lastNew: 0, lastRefreshed: 2 },
				at,
			),
		).toBe("Last checked 2 hours ago, 2 updated");
	});
});
