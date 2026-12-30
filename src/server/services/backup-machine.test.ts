import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkspaceId } from "#/domain/ids";
import { wakeOrTakeOver, wakeUntilItAnswers } from "./backup-machine";

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const after = <T>(ms: number, value: T | Error) =>
	new Promise<T>((resolve, reject) =>
		setTimeout(
			() => (value instanceof Error ? reject(value) : resolve(value)),
			ms,
		),
	);

/** The chat's machine wakes after `wake` ms; a fresh one is made in 2 s and filled in 5 s. */
function chat(options: {
	wake: number | [number, Error];
	saved?: boolean;
	whole?: boolean | Error;
	slot?: boolean;
}) {
	const events: string[] = [];
	const [wakeMs, wakes] = Array.isArray(options.wake)
		? options.wake
		: [options.wake, undefined];
	const run = wakeOrTakeOver({
		backup: {
			afterMs: 15_000,
			savedWork: async () => {
				events.push("asked");
				return options.saved === false
					? null
					: async () => after(5_000, options.whole ?? true);
			},
		},
		wake: () => after(wakeMs, wakes),
		slot: async () =>
			options.slot === false
				? null
				: async () => {
						events.push("released");
					},
		copy: async () => {
			events.push("copied");
			return after(2_000, "fresh");
		},
		drop: async (machine) => {
			events.push(`dropped ${machine}`);
		},
	});
	const startedAt = Date.now();
	const settled = run.then(
		(machine) => ({ machine, ms: Date.now() - startedAt }),
		(error: Error) => ({ error: error.message, ms: Date.now() - startedAt }),
	);
	return { settled, events };
}
async function outcome(c: ReturnType<typeof chat>) {
	await vi.advanceTimersByTimeAsync(300_000);
	return c.settled;
}

it("a machine that wakes in time is used, and no other is made", async () => {
	const c = chat({ wake: 14_000 });
	expect(await outcome(c)).toEqual({ machine: null, ms: 14_000 });
	expect(c.events).toEqual([]);
});

it("a fresh machine with the chat's work takes over from one that is slow", async () => {
	const c = chat({ wake: 140_000 });
	expect(await outcome(c)).toEqual({ machine: "fresh", ms: 22_000 });
	expect(c.events).toEqual(["asked", "copied", "released"]);
});

it("the chat's own machine wins when it wakes first, and the other goes", async () => {
	const c = chat({ wake: 18_000 });
	expect(await outcome(c)).toEqual({ machine: null, ms: 18_000 });
	expect(c.events).toEqual(["asked", "copied", "dropped fresh", "released"]);
});

it("waits for the chat's own machine when something was never saved", async () => {
	const unsaved = chat({ wake: 60_000, saved: false });
	expect(await outcome(unsaved)).toEqual({ machine: null, ms: 60_000 });
	expect(unsaved.events).toEqual(["asked"]);
	// Found only on the fresh machine: a file the copy leaves out differs there.
	const missing = chat({ wake: 60_000, whole: false });
	expect(await outcome(missing)).toEqual({ machine: null, ms: 60_000 });
	expect(missing.events).toContain("dropped fresh");
	const broken = chat({ wake: 60_000, whole: new Error("restore failed") });
	expect(await outcome(broken)).toEqual({ machine: null, ms: 60_000 });
	expect(broken.events).toContain("dropped fresh");
});

it("waits when too many fresh machines are being made", async () => {
	const c = chat({ wake: 60_000, slot: false });
	expect(await outcome(c)).toEqual({ machine: null, ms: 60_000 });
	expect(c.events).toEqual(["asked"]);
});

it("a wake that fails says so, unless the fresh machine takes over", async () => {
	const refused = new Error("did not start");
	expect(await outcome(chat({ wake: [3_000, refused] }))).toEqual({
		error: "did not start",
		ms: 3_000,
	});
	expect(await outcome(chat({ wake: [16_000, refused] }))).toEqual({
		machine: "fresh",
		ms: 22_000,
	});
	expect(
		await outcome(chat({ wake: [16_000, refused], whole: false })),
	).toEqual({ error: "did not start", ms: 22_000 });
});

it("a machine is awake once a command runs on it, and a quick wake is not asked", async () => {
	const vm = WorkspaceId("vm");
	const exec = vi
		.fn()
		.mockRejectedValueOnce(new Error("timeout"))
		.mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" });
	await wakeUntilItAnswers({ ensureRunning: async (id) => id, exec }, vm);
	expect(exec).not.toHaveBeenCalled();
	const slow = wakeUntilItAnswers(
		{ ensureRunning: () => after(40_000, vm), exec },
		vm,
	);
	await vi.advanceTimersByTimeAsync(40_000);
	await slow;
	expect(exec).toHaveBeenCalledTimes(2);
});
