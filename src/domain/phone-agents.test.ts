import { describe, expect, it } from "vitest";
import { agentsBox, type BoxThread } from "./phone-agents";

const thread = (title: string, change: Partial<BoxThread> = {}): BoxThread => ({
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
