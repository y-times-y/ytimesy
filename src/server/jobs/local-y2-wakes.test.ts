import { describe, expect, test, vi } from "vitest";
import { INTERNAL_EVENT_PREFIX } from "../../domain/child-task-activity";
import type { LocalSendRequest } from "./local-send";
import {
	createLocalY2Wakes,
	type LocalSettledNote,
	type LocalY2WakeDeps,
} from "./local-y2-wakes";

const target = { projectId: "p1", y2ChatId: "y2-p1", folder: "/code/shop" };
const finished: LocalSettledNote = {
	title: "Write the release notes",
	state: "finished",
	waitingOn: null,
	prUrl: null,
	ask: null,
	canvas: null,
	failure: null,
	result: "Echo: Write the release notes",
};

function setup(over: Partial<LocalY2WakeDeps> = {}) {
	const sent: LocalSendRequest[] = [];
	let id = 0;
	const wakes = createLocalY2Wakes({
		targetOf: (chatId) => (chatId.startsWith("t") ? target : null),
		noteOf: () => finished,
		working: () => [],
		routeFor: () => "local/anthropic/claude-x",
		exists: () => true,
		submit: async (request) => {
			sent.push(request);
			return { started: true };
		},
		newId: () => `id${++id}`,
		...over,
	});
	return { wakes, sent };
}

describe("a computer's Super agent is woken when a thread of its project settles", () => {
	test("a finished thread: one hidden wake with the thread's line and what it said", async () => {
		vi.useFakeTimers();
		const { wakes, sent } = setup();
		wakes.settled({ chatId: "t1", turnId: "u1", settled: "completed" });
		await vi.runAllTimersAsync();
		expect(sent).toHaveLength(1);
		const wake = sent[0] as LocalSendRequest;
		expect(wake.chatId).toBe("y2-p1");
		expect(wake.modelId).toBe("local/anthropic/claude-x");
		expect(wake.text.startsWith(INTERNAL_EVENT_PREFIX)).toBe(true);
		expect(wake.text).toContain(
			'- "Write the release notes" finished its turn (said: "Echo: Write the release notes").',
		);
		expect(wake.newChat).toBeUndefined();
		vi.useRealTimers();
	});

	test("the same turn told twice wakes once; a stopped turn and the Super agent's own turn wake nobody", async () => {
		vi.useFakeTimers();
		const { wakes, sent } = setup({
			targetOf: () => target,
		});
		wakes.settled({ chatId: "t1", turnId: "u1", settled: "completed" });
		wakes.settled({ chatId: "t1", turnId: "u1", settled: "completed" });
		wakes.settled({ chatId: "t2", turnId: "u2", settled: "cancelled" });
		wakes.settled({ chatId: "y2-p1", turnId: "u3", settled: "completed" });
		await vi.runAllTimersAsync();
		expect(sent).toHaveLength(1);
		vi.useRealTimers();
	});

	test("a Super agent that never ran is opened in its project's folder by its first wake", async () => {
		vi.useFakeTimers();
		const { wakes, sent } = setup({ exists: () => false });
		wakes.settled({ chatId: "t1", turnId: "u1", settled: "completed" });
		await vi.runAllTimersAsync();
		expect(sent[0]?.newChat).toEqual({
			projectId: "p1",
			folder: "/code/shop",
		});
		vi.useRealTimers();
	});

	test("two threads settling within a second: one wake names both; the next a second later is its own", async () => {
		vi.useFakeTimers();
		const { wakes, sent } = setup({
			noteOf: (chatId) => ({ ...finished, title: `Thread ${chatId}` }),
		});
		wakes.settled({ chatId: "t1", turnId: "u1", settled: "completed" });
		await vi.advanceTimersByTimeAsync(0);
		wakes.settled({ chatId: "t2", turnId: "u2", settled: "completed" });
		wakes.settled({ chatId: "t3", turnId: "u3", settled: "completed" });
		await vi.advanceTimersByTimeAsync(1500);
		expect(sent).toHaveLength(2);
		expect(sent[1]?.text).toContain('"Thread t2"');
		expect(sent[1]?.text).toContain('"Thread t3"');
		vi.useRealTimers();
	});

	test("needs the person and failed say so, with the question and the failure", async () => {
		vi.useFakeTimers();
		const { wakes, sent } = setup({
			noteOf: (chatId) =>
				chatId === "t1"
					? {
							...finished,
							title: "Pick the database",
							state: "waiting",
							waitingOn: "question",
							ask: 'asks "Which database?" options: Postgres / SQLite',
							result: null,
						}
					: {
							...finished,
							title: "Deploy the preview",
							state: "failed",
							failure: "The model refused the request.",
							result: null,
						},
		});
		wakes.settled({ chatId: "t1", turnId: "u1", settled: "completed" });
		await vi.advanceTimersByTimeAsync(1500);
		wakes.settled({ chatId: "t2", turnId: "u2", settled: "failed" });
		await vi.advanceTimersByTimeAsync(1500);
		expect(sent[0]?.text).toContain(
			'- "Pick the database" needs the person (question; asks "Which database?" options: Postgres / SQLite).',
		);
		expect(sent[1]?.text).toContain(
			'- "Deploy the preview" failed (failure: The model refused the request.).',
		);
		vi.useRealTimers();
	});

	test("no route to run the Super agent on: no wake, nothing thrown", async () => {
		vi.useFakeTimers();
		const { wakes, sent } = setup({ routeFor: () => null });
		wakes.settled({ chatId: "t1", turnId: "u1", settled: "completed" });
		await vi.runAllTimersAsync();
		expect(sent).toHaveLength(0);
		vi.useRealTimers();
	});
});
