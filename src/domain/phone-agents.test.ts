import { describe, expect, it } from "vitest";
import {
	agentsBox,
	type BoxThread,
	liveBox,
	liveBoxIsOver,
} from "./phone-agents";
import { threadColor } from "./thread-color";

const thread = (title: string, change: Partial<BoxThread> = {}): BoxThread => ({
	id: title,
	threadNumber: null,
	since: null,
	title,
	running: false,
	stopped: false,
	turnStatus: "completed",
	waitingOn: null,
	pullNumber: null,
	...change,
});
const working = { running: true, turnStatus: "running" } as const;

describe("the box of every agent", () => {
	it("puts what needs the person first, and counts", () => {
		expect(
			agentsBox([
				thread("Retry", working),
				thread("Cancel", { waitingOn: "push" }),
				thread("Side chat", { pullNumber: 771 }),
			]),
		).toEqual({
			title: "1 working, 1 needs you",
			body: "Cancel: needs you\nRetry: working\nSide chat: done, #771",
		});
	});

	it("says how it went once nothing runs", () => {
		expect(
			agentsBox([
				thread("Side chat"),
				thread("Retry", { turnStatus: "failed", waitingOn: "failed" }),
				thread("Paint", { turnStatus: "idle", stopped: true }),
			]),
		).toEqual({
			title: "1 done, 2 stopped",
			body: "Side chat: done\nRetry: stopped\nPaint: stopped",
		});
	});

	it("a question asked in a running turn needs the person", () => {
		expect(
			agentsBox([thread("Retry", { ...working, waitingOn: "question" })])
				?.title,
		).toBe("1 needs you");
	});

	it("keeps to four lines, and says how many more", () => {
		const many = ["A", "B", "C", "D", "E"].map((name) => thread(name, working));
		expect(agentsBox(many)?.body).toBe(
			"A: working\nB: working\nC: working\n2 more",
		);
		expect(agentsBox(many.slice(1))?.body.split("\n")).toHaveLength(4);
	});

	it("is nothing with no threads", () => {
		expect(agentsBox([])).toBeNull();
	});
});

describe("the box on an iPhone", () => {
	const since = "2027-01-01T10:00:00.000Z";

	it("has each thread's colour, and a clock only while it works", () => {
		const box = liveBox([
			thread("Retry", { ...working, since, threadNumber: 2 }),
			thread("Cancel", { waitingOn: "push", threadNumber: 1 }),
			thread("Side chat", { pullNumber: 771 }),
		]);
		expect(box).toMatchObject({
			title: "1 working, 1 needs you",
			working: 1,
			needs: 1,
			more: 0,
		});
		expect(box?.rows).toEqual([
			{
				title: "Cancel",
				state: "needs you",
				color: threadColor({ id: "", threadNumber: 1 }),
			},
			{
				title: "Retry",
				state: "working",
				color: threadColor({ id: "", threadNumber: 2 }),
				since: Date.parse(since),
			},
			{
				title: "Side chat",
				state: "done",
				color: threadColor({ id: "Side chat" }),
				pull: 771,
			},
		]);
	});

	it("is over once nothing works or waits for the person", () => {
		const over = (...threads: BoxThread[]) => {
			const box = liveBox(threads);
			return box && liveBoxIsOver(box);
		};
		expect(over(thread("A", working), thread("B"))).toBe(false);
		expect(over(thread("A", { waitingOn: "push" }))).toBe(false);
		expect(over(thread("A"))).toBe(true);
		expect(liveBox([])).toBeNull();
	});

	it("fits what Apple carries, whatever the titles", () => {
		const long = Array.from({ length: 9 }, (_, n) =>
			thread(`${n}${"長".repeat(300)}`, { ...working, since }),
		);
		const box = liveBox(long);
		expect(box?.rows).toHaveLength(3);
		expect(box?.more).toBe(6);
		expect(Buffer.byteLength(JSON.stringify(box))).toBeLessThan(2_000);
	});
});
