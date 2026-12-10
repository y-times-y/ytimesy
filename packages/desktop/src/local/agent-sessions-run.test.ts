import { describe, expect, it, vi } from "vitest";
import { type JobProcess, runJob } from "./agent-sessions-run.ts";

/** A reader process the test drives by hand. */
function fakeProcess() {
	const handlers: {
		message?: (value: unknown) => void;
		error?: (error: Error) => void;
		exit?: (code: number | null) => void;
	} = {};
	const killed = vi.fn();
	const sent: unknown[] = [];
	const process: JobProcess = {
		send: (job) => sent.push(job),
		onMessage: (handler) => {
			handlers.message = handler;
		},
		onError: (handler) => {
			handlers.error = handler;
		},
		onExit: (handler) => {
			handlers.exit = handler;
		},
		kill: killed,
	};
	return { process, handlers, killed, sent };
}

const job = { kind: "list", home: "/h", tool: "codex" } as const;

describe("runJob", () => {
	it("sends the job, resolves with the answer and ends the process", async () => {
		const fake = fakeProcess();
		const promise = runJob(() => fake.process, job, 1000);
		expect(fake.sent).toEqual([job]);
		fake.handlers.message?.({ tool: "codex", sessions: [] });
		await expect(promise).resolves.toEqual({ tool: "codex", sessions: [] });
		// The process is ended after every job: its memory goes back to the system.
		expect(fake.killed).toHaveBeenCalledTimes(1);
	});

	it("rejects with the failure class a reader reports", async () => {
		const fake = fakeProcess();
		const promise = runJob(() => fake.process, job, 1000);
		fake.handlers.message?.({ failed: "RangeError" });
		await expect(promise).rejects.toThrow("RangeError");
		expect(fake.killed).toHaveBeenCalledTimes(1);
	});

	it("rejects with timeout and ends the process when the budget runs out", async () => {
		vi.useFakeTimers();
		try {
			const fake = fakeProcess();
			const promise = runJob(() => fake.process, job, 50);
			const assertion = expect(promise).rejects.toThrow("timeout");
			await vi.advanceTimersByTimeAsync(60);
			await assertion;
			expect(fake.killed).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it("rejects when the process dies without answering, and only settles once", async () => {
		const fake = fakeProcess();
		const promise = runJob(() => fake.process, job, 1000);
		fake.handlers.exit?.(137);
		fake.handlers.message?.({ tool: "codex", sessions: [] });
		await expect(promise).rejects.toThrow("reader stopped (exit 137)");
		expect(fake.killed).toHaveBeenCalledTimes(1);
	});

	it("rejects when the process cannot start", async () => {
		await expect(
			runJob(
				() => {
					throw new Error("spawn failed");
				},
				job,
				1000,
			),
		).rejects.toThrow("spawn failed");
	});
});

describe("createSpareReader", () => {
	it("hands out the process started ahead, once, and starts a new one for the next read", async () => {
		const { createSpareReader } = await import("./agent-sessions-run.ts");
		const made: ReturnType<typeof fakeProcess>[] = [];
		const spare = createSpareReader(() => {
			const fake = fakeProcess();
			made.push(fake);
			return fake.process;
		}, 1000);
		spare.prewarm();
		spare.prewarm();
		expect(made).toHaveLength(1);
		expect(spare.take()).toBe(made[0]?.process);
		// Nothing spare any more: the next take starts one on the spot.
		expect(spare.take()).toBe(made[1]?.process);
		expect(made).toHaveLength(2);
	});

	it("ends a spare process nobody used", async () => {
		vi.useFakeTimers();
		try {
			const { createSpareReader } = await import("./agent-sessions-run.ts");
			const fake = fakeProcess();
			const spare = createSpareReader(() => fake.process, 1000);
			spare.prewarm();
			await vi.advanceTimersByTimeAsync(1100);
			expect(fake.killed).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});
});
