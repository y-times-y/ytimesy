import { describe, expect, it, vi } from "vitest";
import type { ApiTurn } from "../adapters/api-turns";
import type { WorkspaceMachines } from "../services/workspace-machines";

vi.mock("./api-turn", () => ({ runApiTurn: vi.fn() }));
vi.mock("./conversation-delivery", () => ({
	relayConversationDeliveriesOnce: vi.fn(async () => undefined),
}));

import { ApiTurnCancelled, ClaudeRunnerBusy } from "#/domain/api-turn-failure";
import { CoordinationFailure } from "#/domain/conversation-turn-control";
import {
	CERTAIN_START_ATTEMPTS,
	CLAUDE_ROOM_GIVEN_UP_MESSAGE,
	MACHINE_CANNOT_START_MESSAGE,
	TRANSIENT_RETRY_WINDOW_MS,
} from "#/domain/turn-interruption";
import { MAX_BOX_STEP_RETRIES, runBoxTurn } from "./box-runner";
import { edgeTurnDeps, loadTurnHistory } from "./box-turn-loop";
import { TurnBoxLeaseLost } from "./turn-box-client";
import { TurnBoxVmRefused } from "./turn-box-vm-machines";

const machines = {} as WorkspaceMachines;
const turn = (extra: Partial<ApiTurn> = {}) =>
	({
		id: "t1",
		session_id: "s1",
		user_id: "u1",
		lease_id: "lease-1",
		state: "running",
		messages: [],
		items: [],
		...extra,
	}) as ApiTurn;

const deps = (
	runs: (() => Promise<unknown>)[],
	rereads: (ApiTurn | null)[] = [],
) => {
	const calls: { index: number; resumed?: boolean }[] = [];
	const run = vi.fn(
		async (
			_m: unknown,
			_t: unknown,
			step: { index: number; resumed?: boolean },
		) => {
			calls.push({ index: step.index, resumed: step.resumed });
			return (await (runs.shift() as () => Promise<unknown>)()) as never;
		},
	);
	const reread = vi.fn(
		async () => (rereads.length ? rereads.shift() : turn()) as ApiTurn | null,
	);
	const abandon = vi.fn(async () => true);
	const pause = vi.fn(async (_ms: number) => undefined);
	return {
		calls,
		d: { run, reread, abandon, pause } as never,
		abandon,
		pause,
		run,
	};
};

describe("runBoxTurn", () => {
	it("runs the turn as one step and returns its outcome", async () => {
		const { calls, d } = deps([async () => "completed"]);
		await expect(runBoxTurn(machines, turn(), d)).resolves.toBe("completed");
		expect(calls).toEqual([{ index: 1, resumed: false }]);
	});

	it("starts a turn another box lost as a resumed step", async () => {
		const { calls, d } = deps([async () => "completed"]);
		await runBoxTurn(machines, turn({ run_attempts: 1 }), d);
		expect(calls[0]?.resumed).toBe(true);
	});

	it("reads the turn again and goes on when a step continues it", async () => {
		const next = turn({
			items: [{ kind: "agentMessage", id: "a", text: "x" }] as never,
		});
		const { calls, d, run } = deps(
			[async () => "continue", async () => "completed"],
			[next],
		);
		await expect(runBoxTurn(machines, turn(), d)).resolves.toBe("completed");
		expect(calls).toEqual([
			{ index: 1, resumed: false },
			{ index: 2, resumed: false },
		]);
		expect(run.mock.calls[1]?.[1]).toBe(next);
	});

	it("retries a step that throws as a resumed one, and fails the turn after too many", async () => {
		const boom = () => Promise.reject(new Error("socket closed"));
		const ok = deps([boom, async () => "completed"]);
		await expect(runBoxTurn(machines, turn(), ok.d)).resolves.toBe("completed");
		expect(ok.calls.map((call) => call.resumed)).toEqual([false, true]);
		expect(ok.pause).toHaveBeenCalledWith(5_000);

		const bad = deps(
			Array.from({ length: MAX_BOX_STEP_RETRIES + 1 }, () => boom),
		);
		await expect(runBoxTurn(machines, turn(), bad.d)).rejects.toThrow(
			"socket closed",
		);
		expect(bad.abandon).toHaveBeenCalledWith(
			"t1",
			"lease-1",
			expect.stringContaining("the turn was stopped"),
		);
		expect(bad.run).toHaveBeenCalledTimes(MAX_BOX_STEP_RETRIES + 1);
	});

	// Production 2026-12-24: such a start was repeated for 15 minutes, and the
	// chat then ended without a word.
	it("stops after a few tries when the machine start is refused for good, and says so", async () => {
		const refused = () =>
			Promise.reject(
				new TurnBoxVmRefused(503, "unavailable", { reason: "start-refused" }),
			);
		const d = deps(Array.from({ length: 20 }, () => refused));
		await expect(runBoxTurn(machines, turn(), d.d)).rejects.toThrow();
		expect(d.run).toHaveBeenCalledTimes(CERTAIN_START_ATTEMPTS);
		expect(d.abandon).toHaveBeenCalledWith(
			"t1",
			"lease-1",
			MACHINE_CANNOT_START_MESSAGE,
		);
	});

	it("starts the count again when something else fails in between", async () => {
		const refused = () =>
			Promise.reject(
				new TurnBoxVmRefused(503, "unavailable", { reason: "start-refused" }),
			);
		const other = () =>
			Promise.reject(new TurnBoxVmRefused(503, "unavailable"));
		const d = deps([
			...Array.from({ length: CERTAIN_START_ATTEMPTS - 1 }, () => refused),
			other,
			refused,
			async () => "completed",
		]);
		await expect(runBoxTurn(machines, turn(), d.d)).resolves.toBe("completed");
	});

	it("rides out a 10-minute coordinator outage with backoff and completes the turn (fault injection)", async () => {
		const outage = () =>
			Promise.reject(
				new CoordinationFailure(
					"renew",
					{ kind: "transport", category: "timeout" },
					3,
				),
			);
		const runs = [
			...Array.from({ length: 12 }, () => outage),
			async () => "completed",
		];
		const clock = vi.spyOn(Date, "now");
		let now = 1_000_000;
		clock.mockImplementation(() => now);
		try {
			const d = deps(runs);
			d.pause.mockImplementation(async (ms: number) => {
				now += ms;
			});
			await expect(runBoxTurn(machines, turn(), d.d)).resolves.toBe(
				"completed",
			);
			expect(d.abandon).not.toHaveBeenCalled();
			expect(d.run).toHaveBeenCalledTimes(13);
			// Backoff grows to its cap; every retry after the first is a resumed step.
			const waits = d.pause.mock.calls.map((call) => call[0]);
			expect(waits.slice(0, 5)).toEqual([
				5_000, 10_000, 20_000, 40_000, 60_000,
			]);
			expect(Math.max(...waits)).toBe(60_000);
			expect(now - 1_000_000).toBeGreaterThan(60_000 * 5);
		} finally {
			clock.mockRestore();
		}
	});

	it("gives up on an outage only after the whole window, and then fails the turn", async () => {
		const clock = vi.spyOn(Date, "now");
		let now = 0;
		clock.mockImplementation(() => now);
		try {
			const outage = () =>
				Promise.reject(
					Object.assign(new Error("x"), {
						name: "TurnBoxVmRefused",
						status: 503,
					}),
				);
			const d = deps(Array.from({ length: 100 }, () => outage));
			d.pause.mockImplementation(async (ms: number) => {
				now += ms;
			});
			await expect(runBoxTurn(machines, turn(), d.d)).rejects.toThrow();
			expect(now).toBeGreaterThanOrEqual(TRANSIENT_RETRY_WINDOW_MS - 60_000);
			expect(d.abandon).toHaveBeenCalledOnce();
		} finally {
			clock.mockRestore();
		}
	});

	it("keeps a Claude turn with no room in line, and says why if it never came", async () => {
		const clock = vi.spyOn(Date, "now");
		let now = 0;
		clock.mockImplementation(() => now);
		try {
			const busy = () => Promise.reject(new ClaudeRunnerBusy());
			const d = deps(Array.from({ length: 100 }, () => busy));
			d.pause.mockImplementation(async (ms: number) => {
				now += ms + 15_000;
			});
			await expect(runBoxTurn(machines, turn(), d.d)).rejects.toThrow();
			expect(now).toBeGreaterThan(TRANSIENT_RETRY_WINDOW_MS * 3);
			expect(d.abandon).toHaveBeenCalledWith(
				expect.anything(),
				expect.anything(),
				CLAUDE_ROOM_GIVEN_UP_MESSAGE,
			);
		} finally {
			clock.mockRestore();
		}
	});

	it("does not retry a turn it no longer owns (stopped, finished, taken over)", async () => {
		const lost = deps([() => Promise.reject(new Error("lease lost"))], [null]);
		await expect(runBoxTurn(machines, turn(), lost.d)).rejects.toThrow(
			"lease lost",
		);
		expect(lost.run).toHaveBeenCalledTimes(1);
		expect(lost.abandon).not.toHaveBeenCalled();
		// A turn that ended between steps is not run again either.
		const ended = deps([async () => "continue"], [null]);
		await expect(runBoxTurn(machines, turn(), ended.d)).resolves.toBe(
			"unavailable",
		);
		await expect(
			runBoxTurn(machines, turn({ lease_id: null }), ended.d),
		).resolves.toBe("unavailable");
	});
});

describe("a turn a box gives up", () => {
	it("keeps what it had and ends with the reason, never in silence", async () => {
		const finalize = vi.fn(async () => "failed");
		const d = edgeTurnDeps(
			{
				history: async () => ({
					messages: [],
					items: [{ kind: "userMessage", id: "t1:user", text: "hi" }],
				}),
				finalize,
			} as never,
			{} as never,
		);
		await expect(
			d.abandon("t1", "lease-1", MACHINE_CANNOT_START_MESSAGE),
		).resolves.toBe(true);
		expect(finalize).toHaveBeenCalledWith("failed", [
			{ kind: "userMessage", id: "t1:user", text: "hi" },
			{ kind: "error", id: "t1:lost", message: MACHINE_CANNOT_START_MESSAGE },
		]);
	});
});

// Stop while a machine is starting (2026-12-28): the start was waited out, or
// the wait before its retry, and the turn was never settled by its box.
describe("Stop while a turn waits", () => {
	const session = (extra: Record<string, unknown> = {}) => {
		const finalize = vi.fn(async (state: string) => state);
		const made = {
			turn: { id: "t1" },
			savedHistory: () => null,
			history: async () => ({
				messages: [],
				items: [{ kind: "userMessage", id: "t1:user", text: "hi" }],
			}),
			finalize,
			wasStopped: () => false,
			onCancel: undefined as (() => void) | undefined,
			...extra,
		};
		return { made, finalize };
	};
	const started = (made: unknown, run: unknown, pause?: unknown) => ({
		...edgeTurnDeps(made as never, {} as never, run as never),
		...(pause ? { pause: pause as never } : {}),
	});
	const items = [{ kind: "userMessage", id: "t1:user", text: "hi" }] as never;

	it("tells the step that is running at once, with the person's Stop as the reason", async () => {
		const { made } = session();
		let reason: unknown;
		const run = vi.fn(
			(_m: unknown, _t: unknown, step: { signal: AbortSignal }) =>
				new Promise((resolve) =>
					step.signal.addEventListener("abort", () => {
						reason = step.signal.reason;
						resolve("cancelled");
					}),
				),
		);
		const over = runBoxTurn(machines, turn({ items }), started(made, run));
		await Promise.resolve();
		made.onCancel?.();
		await expect(over).resolves.toBe("cancelled");
		expect(reason).toBeInstanceOf(ApiTurnCancelled);
	});

	it("ends the wait before a retry and settles the turn as stopped", async () => {
		const { made, finalize } = session();
		const run = vi.fn(() => Promise.reject(new Error("machine start failed")));
		// A wait that never ends by itself.
		const pause = vi.fn(() => new Promise<void>(() => undefined));
		const over = runBoxTurn(
			machines,
			turn({ items }),
			started(made, run, pause),
		);
		await vi.waitFor(() => expect(pause).toHaveBeenCalled());
		made.onCancel?.();
		await expect(over).resolves.toBe("cancelled");
		expect(run).toHaveBeenCalledTimes(1);
		expect(finalize).toHaveBeenCalledExactlyOnceWith("cancelled", items);
	});

	it("settles a turn the edge says was stopped when its step failed", async () => {
		const { made, finalize } = session();
		made.history = async () => {
			made.onCancel?.();
			throw new ApiTurnCancelled();
		};
		const run = vi.fn(() => Promise.reject(new Error("machine start failed")));
		await expect(
			runBoxTurn(machines, turn({ items }), started(made, run)),
		).resolves.toBe("cancelled");
		expect(finalize).toHaveBeenCalledExactlyOnceWith("cancelled", items);
	});

	it("never settles a turn another box took over", async () => {
		const { made, finalize } = session({
			history: async () => {
				throw new TurnBoxLeaseLost();
			},
		});
		const run = vi.fn(() => Promise.reject(new Error("lease lost")));
		await expect(
			runBoxTurn(machines, turn({ items }), started(made, run)),
		).rejects.toThrow("lease lost");
		expect(finalize).not.toHaveBeenCalled();
	});

	it("a Stop that came before the turn ran is known at its first step", async () => {
		const { made } = session({ wasStopped: () => true });
		const run = vi.fn(
			async (_m: unknown, _t: unknown, step: { signal: AbortSignal }) =>
				step.signal.aborted ? "cancelled" : "completed",
		);
		await expect(
			runBoxTurn(machines, turn({ items }), started(made, run)),
		).resolves.toBe("cancelled");
	});
});

// Production 2026-12-29: a failed first load dropped the turn at once, and
// only the lease running out 45 s later let anyone try again.
describe("loading a claimed turn", () => {
	const history = { version: "1", messages: [], items: [] };

	it("tries again when the load fails, then runs", async () => {
		const load = vi
			.fn()
			.mockRejectedValueOnce(new Error("Turn box history failed (503)."))
			.mockResolvedValue(history);
		const pause = vi.fn(async () => undefined);
		await expect(
			loadTurnHistory({ history: load } as never, pause),
		).resolves.toBe(history);
		expect(load).toHaveBeenCalledTimes(2);
		expect(pause).toHaveBeenCalledTimes(1);
	});

	it("ends with the real cause when it keeps failing", async () => {
		const load = vi.fn(async () => {
			throw new Error("Turn box history failed (413).");
		});
		await expect(
			loadTurnHistory({ history: load } as never, async () => undefined),
		).rejects.toThrow("Turn box history failed (413).");
		expect(load).toHaveBeenCalledTimes(3);
	});

	it.each([new TurnBoxLeaseLost(), new ApiTurnCancelled()])(
		"never repeats it for a turn that is stopped or another's: %s",
		async (error) => {
			const load = vi.fn(async () => {
				throw error;
			});
			await expect(
				loadTurnHistory({ history: load } as never, async () => undefined),
			).rejects.toBe(error);
			expect(load).toHaveBeenCalledTimes(1);
		},
	);
});
