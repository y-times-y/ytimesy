import { describe, expect, it } from "vitest";
import {
	type AppQuietFailure,
	createAppQuietFailures,
} from "./app-quiet-failures.ts";

function setup(pages = 1) {
	const delivered: AppQuietFailure[] = [];
	let now = 1_000_000;
	const failures = createAppQuietFailures({
		deliver: (failure) => {
			if (pages > 0) delivered.push(failure);
			return pages;
		},
		now: () => now,
	});
	return {
		failures,
		delivered,
		advance: (ms: number) => {
			now += ms;
		},
		setPages: (n: number) => {
			pages = n;
		},
	};
}

describe("the app's own failures, handed to the page", () => {
	it("a main-process error: its class and a typed reason, never its message", () => {
		const { failures, delivered } = setup();
		failures.mainError(
			"uncaught-exception",
			Object.assign(new Error("open /Users/het/secret/chat.txt failed"), {
				name: "TypeError",
			}),
		);
		expect(delivered).toEqual([
			{
				kind: "main-error",
				field: "uncaught-exception",
				errorClass: "TypeError",
				process: "main",
			},
		]);
		expect(JSON.stringify(delivered)).not.toContain("secret");
	});

	it("a gone renderer names Electron's reason; an unknown one is abnormal-exit", () => {
		const { failures, delivered } = setup();
		failures.rendererGone("oom");
		failures.rendererGone("something-new");
		expect(delivered).toEqual([
			{ kind: "renderer-gone", field: "oom", process: "renderer" },
			{ kind: "renderer-gone", field: "abnormal-exit", process: "renderer" },
		]);
	});

	it("the runner's failures: a worker error, a crash exit, a rejection, a failed turn", () => {
		const { failures, delivered } = setup();
		failures.workerError("worker-error", "RangeError");
		failures.workerError("worker-exit");
		failures.workerError("unhandled-rejection", "not a class name!");
		failures.turnFailed("TimeoutError");
		expect(delivered).toEqual([
			{
				kind: "worker-error",
				field: "worker-error",
				errorClass: "RangeError",
				process: "runner",
			},
			{ kind: "worker-error", field: "worker-exit", process: "runner" },
			{
				kind: "worker-error",
				field: "unhandled-rejection",
				errorClass: "Error",
				process: "runner",
			},
			{ kind: "turn-failed", errorClass: "TimeoutError", process: "runner" },
		]);
	});

	it("a failed tool call of a turn: once per call, its tool and reason, never its output", () => {
		const { failures, delivered } = setup();
		const failed = {
			kind: "dynamicToolCall",
			id: "item-1",
			tool: "run_code",
			status: "failed",
			output:
				"The argument 'filename' must be a file URL object, file URL string, or absolute path string. Received undefined (/Users/het/app)",
		};
		const running = { ...failed, id: "item-2", status: "inProgress" };
		const done = { ...failed, id: "item-3", status: "completed" };
		failures.turnProgress({ sessionId: "chat-1", items: [running, done] });
		failures.turnProgress({ sessionId: "chat-1", items: [failed, done] });
		// The same item again in a later event: not again.
		failures.turnProgress({ sessionId: "chat-1", items: [failed] });
		expect(delivered).toEqual([
			{
				kind: "tool-failed",
				control: "tool:run_code",
				field: "invalid-input",
				process: "runner",
			},
		]);
		expect(JSON.stringify(delivered)).not.toContain("/Users");
	});

	it("a command that exited non-zero is told apart from a tool that broke", () => {
		const { failures, delivered } = setup();
		failures.turnProgress({
			sessionId: "chat-1",
			items: [
				{
					kind: "commandExecution",
					id: "c1",
					status: "failed",
					exitCode: 1,
					output: "1 test failed",
				},
			],
		});
		expect(delivered).toEqual([
			{
				kind: "tool-failed",
				control: "tool:command",
				field: "exit-nonzero",
				process: "runner",
			},
		]);
	});

	it("kept until a page listens (at most 50), then handed over oldest first", () => {
		const { failures, delivered, setPages, advance } = setup(0);
		for (let index = 0; index < 60; index++) {
			failures.workerError("worker-error", `Error${index}Error`);
			advance(3_000);
		}
		expect(delivered).toEqual([]);
		setPages(1);
		const kept = failures.drain();
		expect(kept).toHaveLength(50);
		expect(kept[0]?.errorClass).toBe("Error10Error");
		expect(failures.drain()).toEqual([]);
	});

	it("the same failure at most once a minute, and 30 a minute in all (a looping process cannot flood the page)", () => {
		const { failures, delivered, advance } = setup();
		failures.mainError("unhandled-rejection", new TypeError("x"));
		failures.mainError("unhandled-rejection", new TypeError("y"));
		expect(delivered).toHaveLength(1);
		advance(61_000);
		failures.mainError("unhandled-rejection", new TypeError("z"));
		expect(delivered).toHaveLength(2);
		for (let index = 0; index < 40; index++)
			failures.workerError("worker-error", `Loop${index}Error`);
		// One before the minute, then 30 within it.
		expect(delivered).toHaveLength(31);
	});
});
