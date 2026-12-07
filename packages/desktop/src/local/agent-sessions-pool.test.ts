import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionRef } from "../../../../src/local-sessions/types.ts";
import { createReaderPool } from "./agent-sessions-pool.ts";
import type { JobProcess, SessionsJob } from "./agent-sessions-run.ts";

/** A reader process the test answers by hand. */
function fakeProcess() {
	const handlers: {
		message?: (value: unknown) => void;
		error?: (error: Error) => void;
		exit?: (code: number | null) => void;
	} = {};
	const sent: (SessionsJob & { jobId?: number })[] = [];
	const kill = vi.fn();
	const process: JobProcess = {
		send: (job) => sent.push(job as SessionsJob & { jobId?: number }),
		onMessage: (handler) => {
			handlers.message = handler;
		},
		onError: (handler) => {
			handlers.error = handler;
		},
		onExit: (handler) => {
			handlers.exit = handler;
		},
		kill,
	};
	/** Answers the job sent last (or the one with `jobId`). */
	const answer = (value: unknown, jobId = sent.at(-1)?.jobId) =>
		handlers.message?.({ jobId, value });
	const fail = (failed: string, jobId = sent.at(-1)?.jobId) =>
		handlers.message?.({ jobId, failed });
	return { process, handlers, sent, kill, answer, fail };
}

const ref = (n: number) =>
	({
		tool: "claude",
		id: `s${n}`,
		cwd: "/w",
		updatedAt: n,
		location: `/f${n}`,
	}) as SessionRef;
const read = (n: number): SessionsJob => ({
	kind: "read",
	home: "/h",
	ref: ref(n),
});

function setup(options: { size?: number; maxJobs?: number } = {}) {
	const processes: ReturnType<typeof fakeProcess>[] = [];
	const pool = createReaderPool({
		launch: () => {
			const fake = fakeProcess();
			processes.push(fake);
			return fake.process;
		},
		size: options.size ?? 2,
		maxJobsPerProcess: options.maxJobs ?? 3,
		budgetMs: 1000,
		idleMs: 200,
	});
	return { pool, processes };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the reader pool", () => {
	it("runs at most `size` reads at once, the rest wait for a free reader", async () => {
		const t = setup({ size: 2 });
		const results = [1, 2, 3].map((n) => t.pool.run<string>(read(n)));
		expect(t.processes).toHaveLength(2);
		expect(t.processes.map((p) => p.sent.length)).toEqual([1, 1]);
		t.processes[0]?.answer("one");
		await expect(results[0]).resolves.toBe("one");
		// The freed reader takes the third without a new process.
		expect(t.processes).toHaveLength(2);
		expect(t.processes[0]?.sent).toHaveLength(2);
		t.processes[1]?.answer("two");
		t.processes[0]?.answer("three");
		await expect(results[1]).resolves.toBe("two");
		await expect(results[2]).resolves.toBe("three");
	});

	it("reuses one process for many reads, then replaces it after its job limit", async () => {
		const t = setup({ size: 1, maxJobs: 2 });
		for (const n of [1, 2]) {
			const promise = t.pool.run(read(n));
			t.processes[0]?.answer(n);
			await promise;
		}
		expect(t.processes).toHaveLength(1);
		expect(t.processes[0]?.kill).toHaveBeenCalledTimes(1);
		const third = t.pool.run(read(3));
		expect(t.processes).toHaveLength(2);
		t.processes[1]?.answer(3);
		await third;
	});

	it("rejects with the class a reader reports and keeps the process for the next read", async () => {
		const t = setup({ size: 1 });
		const first = t.pool.run(read(1));
		t.processes[0]?.fail("RangeError");
		await expect(first).rejects.toThrow("RangeError");
		const second = t.pool.run(read(2));
		t.processes[0]?.answer("fine");
		await expect(second).resolves.toBe("fine");
		expect(t.processes).toHaveLength(1);
	});

	it("a reader that dies mid-read fails that read only; the next read gets a new process", async () => {
		const t = setup({ size: 1 });
		const first = t.pool.run(read(1));
		const second = t.pool.run(read(2));
		t.processes[0]?.handlers.exit?.(137);
		await expect(first).rejects.toThrow("reader stopped (exit 137)");
		expect(t.processes).toHaveLength(2);
		t.processes[1]?.answer("fine");
		await expect(second).resolves.toBe("fine");
	});

	it("a read over its budget is rejected as a timeout and its process is ended", async () => {
		const t = setup({ size: 1 });
		const first = t.pool.run(read(1));
		const caught = expect(first).rejects.toThrow("timeout");
		await vi.advanceTimersByTimeAsync(1100);
		await caught;
		expect(t.processes[0]?.kill).toHaveBeenCalledTimes(1);
	});

	it("ends every process when it has been idle, and starts again on the next read", async () => {
		const t = setup({ size: 2 });
		const a = t.pool.run(read(1));
		const b = t.pool.run(read(2));
		t.processes[0]?.answer(1);
		t.processes[1]?.answer(2);
		await Promise.all([a, b]);
		expect(t.processes.every((p) => p.kill.mock.calls.length === 0)).toBe(true);
		await vi.advanceTimersByTimeAsync(250);
		expect(t.processes.every((p) => p.kill.mock.calls.length === 1)).toBe(true);
		const c = t.pool.run(read(3));
		expect(t.processes).toHaveLength(3);
		t.processes[2]?.answer(3);
		await c;
	});

	it("close ends everything and rejects what is waiting", async () => {
		const t = setup({ size: 1 });
		const running = t.pool.run(read(1));
		const waiting = t.pool.run(read(2));
		const caught = Promise.allSettled([running, waiting]);
		t.pool.close();
		const settled = await caught;
		expect(settled.map((s) => s.status)).toEqual(["rejected", "rejected"]);
		expect(t.processes[0]?.kill).toHaveBeenCalled();
	});

	it("rejects when a process cannot start", async () => {
		const pool = createReaderPool({
			launch: () => {
				throw new Error("spawn failed");
			},
			size: 1,
			maxJobsPerProcess: 3,
			budgetMs: 1000,
			idleMs: 200,
		});
		await expect(pool.run(read(1))).rejects.toThrow("spawn failed");
	});

	it("only one heavy read runs at a time; lighter reads go past it", async () => {
		const t = setup({ size: 3 });
		const refId = (n: number) =>
			(t.processes[n]?.sent[0] as { ref?: { id?: string } })?.ref?.id;
		const heavy1 = t.pool.run(read(1), { heavy: true });
		const heavy2 = t.pool.run(read(2), { heavy: true });
		const light = t.pool.run(read(3));
		// Two readers started: the first heavy and the light one; the second heavy waits.
		expect(t.processes).toHaveLength(2);
		expect([refId(0), refId(1)]).toEqual(["s1", "s3"]);
		t.processes[1]?.answer("light");
		await expect(light).resolves.toBe("light");
		t.processes[0]?.answer("heavy one");
		await expect(heavy1).resolves.toBe("heavy one");
		// The second heavy read runs once the first is done.
		await vi.waitFor(() => expect(t.processes.length).toBeGreaterThan(2));
		const last = t.processes.at(-1);
		expect((last?.sent.at(-1) as { ref?: { id?: string } })?.ref?.id).toBe(
			"s2",
		);
		last?.answer("heavy two");
		await expect(heavy2).resolves.toBe("heavy two");
	});

	it("ends a process after a heavy read, so what it held goes back to the system", async () => {
		const t = setup({ size: 1 });
		const first = t.pool.run(read(1), { heavy: true });
		t.processes[0]?.answer("done");
		await first;
		expect(t.processes[0]?.kill).toHaveBeenCalledTimes(1);
		const next = t.pool.run(read(2));
		expect(t.processes).toHaveLength(2);
		t.processes[1]?.answer("ok");
		await next;
	});
});
