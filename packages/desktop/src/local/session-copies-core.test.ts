import { describe, expect, it } from "vitest";
import {
	isDiverged,
	markNewer,
	newestCopy,
	planAdopt,
	type SessionCopy,
} from "./session-copies-core.ts";

const copy = (over: Partial<SessionCopy> = {}): SessionCopy => ({
	chatId: "own",
	state: "ready",
	originalUpdatedAt: 100,
	untouched: false,
	...over,
});

describe("newestCopy", () => {
	it("is the session's own chat when there is no second chat", () => {
		expect(newestCopy(copy(), undefined)?.chatId).toBe("own");
		expect(newestCopy(undefined, undefined)).toBeUndefined();
	});
	it("is the second chat once it holds as much of the original or more", () => {
		const second = copy({ chatId: "second", originalUpdatedAt: 300 });
		expect(newestCopy(copy(), second)?.chatId).toBe("second");
		expect(
			newestCopy(copy(), copy({ chatId: "second", originalUpdatedAt: 100 }))
				?.chatId,
		).toBe("second");
		expect(newestCopy(undefined, second)?.chatId).toBe("second");
	});
	it("stays the session's own chat when that one is newer", () => {
		expect(
			newestCopy(
				copy({ originalUpdatedAt: 500 }),
				copy({ chatId: "second", originalUpdatedAt: 300 }),
			)?.chatId,
		).toBe("own");
	});
});

describe("isDiverged", () => {
	const session = { id: "s", updatedAt: 500 };
	it("is a chat continued here whose original has grown since the last copy", () => {
		expect(isDiverged(session, copy())).toBe(true);
	});
	it("is not an untouched chat: that one is refreshed in place", () => {
		expect(isDiverged(session, copy({ untouched: true }))).toBe(false);
	});
	it("is not a chat whose copy is as new as the original", () => {
		expect(isDiverged(session, copy({ originalUpdatedAt: 500 }))).toBe(false);
		expect(isDiverged(session, copy({ originalUpdatedAt: 900 }))).toBe(false);
	});
	it("is not a session with no chat, or one still loading", () => {
		expect(isDiverged(session, undefined)).toBe(false);
		expect(isDiverged(session, copy({ state: "pending" }))).toBe(false);
		expect(isDiverged(session, copy({ state: "missing" }))).toBe(false);
	});
});

describe("markNewer", () => {
	const chatIdOf = (key: string) => `chat-${key}`;
	const sessions = [
		{ id: "plain", updatedAt: 500 },
		{ id: "grown", updatedAt: 500 },
		{ id: "copied", updatedAt: 500 },
		{ id: "again", updatedAt: 900 },
		{ id: "none", updatedAt: 500 },
	];
	const info = new Map(
		["plain", "grown", "copied", "again"].map((key) => [
			chatIdOf(key),
			{
				state: "ready" as const,
				originalUpdatedAt: 100,
				untouched: key === "plain",
			},
		]),
	);
	const copies = new Map([
		["copied", copy({ chatId: "c1", originalUpdatedAt: 500, untouched: true })],
		["again", copy({ chatId: "c2", originalUpdatedAt: 500 })],
	]);
	const marked = markNewer({ sessions, chatIdOf, info, copies });

	it("marks only the sessions whose newest chat was continued and is behind", () => {
		expect(marked.filter((row) => row.newer).map((row) => row.id)).toEqual([
			"grown",
			"again",
		]);
	});
	it("stops marking once a second chat holds the newer history", () => {
		expect(marked.find((row) => row.id === "copied")).not.toHaveProperty(
			"newer",
		);
	});
	it("leaves every other row as it was", () => {
		expect(marked[0]).toBe(sessions[0]);
		expect(marked[4]).toBe(sessions[4]);
	});
});

describe("planAdopt", () => {
	const own = copy();
	it("imports a session that is not a chat yet, and one still loading", () => {
		expect(planAdopt({ asNew: false, originalUpdatedAt: 500 })).toEqual({
			do: "import",
		});
		expect(
			planAdopt({
				asNew: true,
				originalUpdatedAt: 500,
				primary: copy({ state: "pending" }),
			}),
		).toEqual({ do: "import" });
	});
	it("opens the existing chat for an ordinary choice, never a second one", () => {
		expect(
			planAdopt({ asNew: false, originalUpdatedAt: 500, primary: own }),
		).toEqual({ do: "import" });
	});
	it("opens the second chat for an ordinary choice once there is one", () => {
		expect(
			planAdopt({
				asNew: false,
				originalUpdatedAt: 500,
				primary: own,
				copy: copy({ chatId: "second", originalUpdatedAt: 300 }),
			}),
		).toEqual({ do: "open", chatId: "second" });
	});
	it("makes a second chat when the newest was continued and the original is newer", () => {
		expect(
			planAdopt({ asNew: true, originalUpdatedAt: 500, primary: own }),
		).toEqual({ do: "copy" });
		expect(
			planAdopt({
				asNew: true,
				originalUpdatedAt: 900,
				primary: own,
				copy: copy({ chatId: "second", originalUpdatedAt: 500 }),
			}),
		).toEqual({ do: "copy" });
	});
	it("refreshes an untouched newest chat in place instead of making another", () => {
		expect(
			planAdopt({
				asNew: true,
				originalUpdatedAt: 900,
				primary: own,
				copy: copy({
					chatId: "second",
					originalUpdatedAt: 500,
					untouched: true,
				}),
			}),
		).toEqual({ do: "refresh", chatId: "second" });
	});
	it("opens the newest chat when nothing is newer (a stale row, a second click)", () => {
		expect(
			planAdopt({
				asNew: true,
				originalUpdatedAt: 500,
				primary: own,
				copy: copy({ chatId: "second", originalUpdatedAt: 500 }),
			}),
		).toEqual({ do: "open", chatId: "second" });
		expect(
			planAdopt({ asNew: true, originalUpdatedAt: 100, primary: own }),
		).toEqual({ do: "open", chatId: "own" });
	});
});
