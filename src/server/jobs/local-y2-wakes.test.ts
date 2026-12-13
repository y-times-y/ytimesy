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

describe("a computer's Super agent is woken when a thread of its project starts, and while one runs long (as the cloud's crew)", () => {
	const MIN = 60_000;
	function clocked(over: Partial<LocalY2WakeDeps> = {}) {
		let at = 1_000_000;
		vi.useFakeTimers({ now: at });
		const working: { id: string; title: string; since: number }[] = [];
		const made = setup({
			targetOf: (chatId) => (chatId.startsWith("t") ? target : null),
			requestOf: (chatId) =>
				chatId === "t-quiet" ? null : `Please do ${chatId}`,
			titleOf: (chatId) => `Thread ${chatId}`,
			working: () => working,
			now: () => Date.now(),
			...over,
		});
		const advance = async (ms: number) => {
			at += ms;
			await vi.advanceTimersByTimeAsync(ms);
		};
		return { ...made, working, advance, at: () => at };
	}
	const start = (
		wakes: ReturnType<typeof setup>["wakes"],
		working: { id: string; title: string; since: number }[],
		chatId: string,
		turnId: string,
	) => {
		if (!working.some((thread) => thread.id === chatId))
			working.push({
				id: chatId,
				title: `Thread ${chatId}`,
				since: Date.now(),
			});
		wakes.started({ chatId, turnId });
	};

	test("a thread the person starts wakes the Super agent at once, with what they asked", async () => {
		const { wakes, sent, working, advance } = clocked();
		start(wakes, working, "t1", "u1");
		await advance(10);
		expect(sent).toHaveLength(1);
		expect(sent[0]?.chatId).toBe("y2-p1");
		expect(sent[0]?.text).toContain(
			'- The person started "Thread t1" themselves (Please do t1).',
		);
		vi.useRealTimers();
	});

	test("the same start told twice wakes once; a turn with no request, a Super agent's own turn and a chat in no project wake nobody", async () => {
		const { wakes, sent, working, advance } = clocked();
		start(wakes, working, "t1", "u1");
		wakes.started({ chatId: "t1", turnId: "u1" });
		await advance(2000);
		start(wakes, working, "t-quiet", "u2");
		wakes.started({ chatId: "y2-p1", turnId: "u3" });
		wakes.started({ chatId: "x1", turnId: "u4" });
		await advance(2000);
		expect(sent).toHaveLength(1);
		vi.useRealTimers();
	});

	test("a thread started again within ten minutes does not wake; its message is told in the next wake", async () => {
		const { wakes, sent, working, advance } = clocked();
		start(wakes, working, "t1", "u1");
		await advance(2000);
		wakes.settled({ chatId: "t1", turnId: "u1", settled: "completed" });
		working.splice(0);
		await advance(2000);
		expect(sent).toHaveLength(2);
		start(wakes, working, "t1", "u2");
		await advance(2000);
		expect(sent).toHaveLength(2);
		wakes.settled({ chatId: "t1", turnId: "u2", settled: "completed" });
		working.splice(0);
		await advance(2000);
		expect(sent).toHaveLength(3);
		expect(sent[2]?.text).toContain(
			'- You were not part of this: "Thread t1" got a message from the person (Please do t1).',
		);
		// Ten minutes after the first start wake, a start wakes again.
		await advance(10 * MIN);
		start(wakes, working, "t1", "u3");
		await advance(2000);
		expect(sent).toHaveLength(4);
		vi.useRealTimers();
	});

	test("the heartbeat: a thread working five minutes with a message held wakes with it and who is working; with nothing to tell it wakes nobody", async () => {
		const { wakes, sent, working, advance } = clocked();
		start(wakes, working, "t1", "u1");
		await advance(2000);
		expect(sent).toHaveLength(1);
		// Nothing new: the five-minute heartbeat is quiet.
		await advance(6 * MIN);
		expect(sent).toHaveLength(1);
		// t2 starts within ten minutes of its own start wake: held, then the heartbeat carries it.
		start(wakes, working, "t2", "v1");
		await advance(2000);
		expect(sent).toHaveLength(2);
		wakes.settled({ chatId: "t2", turnId: "v1", settled: "completed" });
		working.splice(1);
		await advance(2000);
		start(wakes, working, "t2", "v2");
		await advance(2000);
		const before = sent.length;
		await advance(11 * MIN);
		expect(sent.length).toBe(before + 1);
		const beat = sent.at(-1)?.text ?? "";
		expect(beat).toContain('"Thread t2" got a message from the person');
		expect(beat).toContain("Working now:");
		expect(beat).toContain('- "Thread t1" is working on its turn');
		vi.useRealTimers();
	});

	test("a thread working an hour is a stall signal: one wake that says so, once per run", async () => {
		const { wakes, sent, working, advance } = clocked();
		start(wakes, working, "t1", "u1");
		await advance(2000);
		expect(sent).toHaveLength(1);
		await advance(61 * MIN);
		expect(sent).toHaveLength(2);
		expect(sent[1]?.text).toMatch(/- "Thread t1" has worked 6\d min/);
		await advance(120 * MIN);
		expect(sent).toHaveLength(2);
		vi.useRealTimers();
	});

	test("starts count against the same hourly cap as the cloud's (60 a project), and a burst within a second is one wake", async () => {
		const { wakes, sent, working, advance } = clocked();
		start(wakes, working, "t0", "s0");
		start(wakes, working, "t00", "s00");
		await advance(10);
		expect(sent).toHaveLength(1);
		expect(sent[0]?.text).toContain('"Thread t0"');
		expect(sent[0]?.text).toContain('"Thread t00"');
		for (let i = 1; i <= 70; i++) {
			start(wakes, working, `t${i}`, `s${i}`);
			await advance(1100);
		}
		expect(sent).toHaveLength(60);
		vi.useRealTimers();
	});
});
