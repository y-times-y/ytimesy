import { describe, expect, it } from "vitest";
import {
	finishedChats,
	type SeenChat,
	tabTitle,
	type WatchedChat,
} from "./turn-finish-alerts";

/** Looks at one chat's states in order; the outcomes and titles alerted. */
function alerts(...states: Partial<WatchedChat>[]) {
	let seen: ReadonlyMap<string, SeenChat> = new Map();
	const told: string[] = [];
	for (const state of states) {
		const look = finishedChats(seen, [
			{ id: "a", title: "A", running: false, ...state },
		]);
		seen = look.seen;
		told.push(...look.finished.map((chat) => `${chat.title}: ${chat.outcome}`));
	}
	return told;
}

describe("finishedChats", () => {
	it("names chats that stopped running, by how they ended", () => {
		const running = { running: true, turnStatus: "running" as const };
		expect(alerts(running, { turnStatus: "completed" })).toEqual([
			"A: finished",
		]);
		expect(alerts(running, { turnStatus: "failed" })).toEqual(["A: failed"]);
		expect(alerts(running, { waitingOn: "question" })).toEqual([
			"A: needs-you",
		]);
		expect(alerts(running, running)).toEqual([]);
		expect(alerts({ turnStatus: "completed" })).toEqual([]);
	});

	it("says nothing about a Super agent's own wake, unless it needs the person", () => {
		const wake = { role: "y2" as const, running: true, title: "internal text" };
		expect(alerts(wake, { role: "y2" })).toEqual([]);
		expect(alerts(wake, { role: "y2", turnStatus: "failed" })).toEqual([]);
		expect(alerts(wake, { role: "y2", waitingOn: "question" })).toEqual([
			"Super agent: needs-you",
		]);
	});

	it("tells the end of what the person asked a Super agent, by its name", () => {
		const row = { role: "y2" as const, title: "internal text" };
		expect(
			alerts(
				{ ...row, running: true, sending: true },
				{ ...row, running: true },
				row,
				// The next wake is its own again.
				{ ...row, running: true },
				row,
			),
		).toEqual(["Super agent: finished"]);
	});

	it("tells an answer so quick that the page never saw it running, once", () => {
		const row = { role: "y2" as const, title: "internal text" };
		expect(
			alerts({ ...row, sends: 0 }, { ...row, sends: 1 }, { ...row, sends: 1 }),
		).toEqual(["Super agent: finished"]);
		// Seen on its way: told at its end, not twice.
		expect(
			alerts(
				{ ...row, sends: 0 },
				{ ...row, sends: 1, running: true, sending: true },
				{ ...row, sends: 1 },
				{ ...row, sends: 1 },
			),
		).toEqual(["Super agent: finished"]);
		// A chat first seen after its send says nothing.
		expect(alerts({ ...row, sends: 1 })).toEqual([]);
	});

	it("tells one end once, when the list still has the row from before it", () => {
		const old = { updatedAt: "2026-12-25T10:00:00Z" };
		const later = { updatedAt: "2026-12-25T10:00:09Z" };
		expect(
			alerts(
				{ ...old, open: true, running: true },
				{ ...old, open: true },
				{ ...old, running: true },
				later,
			),
		).toEqual(["A: finished"]);
		// A new turn has a new row, or is sent from here.
		expect(
			alerts(
				{ ...old, running: true },
				old,
				{ ...later, running: true },
				later,
			),
		).toHaveLength(2);
		expect(
			alerts(
				{ ...old, running: true },
				old,
				{ ...old, running: true, sending: true },
				later,
			),
		).toHaveLength(2);
	});
});

describe("tabTitle", () => {
	it("adds the dot once and takes it off", () => {
		const marked = tabTitle("ytimesy", true);
		expect(marked).toBe("● ytimesy");
		expect(tabTitle(marked, true)).toBe(marked);
		expect(tabTitle(marked, false)).toBe("ytimesy");
	});
});

describe("a chat that starts to wait on the person", () => {
	const running = { running: true, turnStatus: "running" as const };

	it("is told when the list learns of the question after the end", () => {
		const done = { turnStatus: "completed" as const };
		const asks = { ...done, waitingOn: "question" as const };
		expect(alerts(running, done, asks, asks)).toEqual([
			"A: finished",
			"A: needs-you",
		]);
	});

	it("is told once, whichever list says so and however often", () => {
		const asks = { waitingOn: "push" as const };
		expect(alerts(running, asks, {}, asks)).toEqual(["A: needs-you"]);
	});

	it("is told again for the next question", () => {
		const asks = { waitingOn: "question" as const };
		expect(alerts(running, asks, running, asks)).toHaveLength(2);
	});

	it("says nothing about one that already waited when the page opened", () => {
		expect(
			alerts({ waitingOn: "question" }, { waitingOn: "question" }),
		).toEqual([]);
	});
});
