import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	guardLocalTurn,
	LOCAL_TURN_SILENT_MS,
	liveLocalTurns,
} from "./local-turn-guard";
import { TurnBoxLeaseLost } from "./turn-box-client";

const MIN = 60_000;

/** The parts of a session the guard touches, recording what is written. */
function fakeSession() {
	const calls: { state: string; items: readonly Record<string, unknown>[] }[] =
		[];
	let stopped = false;
	const session = {
		turn: { id: "turn-1", session_id: "chat-1" },
		publishProgress: vi.fn(),
		checkpoint: vi.fn(async () => undefined),
		finalize: vi.fn(
			async (state: string, items: readonly Record<string, unknown>[]) => {
				calls.push({ state, items });
				return state;
			},
		),
		history: vi.fn(async () => ({
			items: [{ kind: "userMessage", id: "u1", text: "hi" }],
			messages: [{ role: "user", content: "hi" }],
		})),
		adapters: () => ({}),
		cancelNow: vi.fn(() => {
			stopped = true;
		}),
		wasStopped: () => stopped,
		stop: () => {
			stopped = true;
		},
		holdWork: () => () => undefined,
	};
	return { session, calls };
}

const never = () => new Promise<never>(() => undefined);
const options = { silentMs: 10 * MIN, checkMs: 30_000 };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("a local turn that ends without settling", () => {
	it("is settled as failed with a plain reason when the run throws", async () => {
		const { session, calls } = fakeSession();
		const outcome = await guardLocalTurn(
			session as never,
			async () => {
				throw new Error("boom with a /private/path");
			},
			options,
		);
		expect(outcome).toBe("failed");
		expect(calls).toHaveLength(1);
		expect(calls[0]?.state).toBe("failed");
		const last = calls[0]?.items.at(-1) as { kind: string; message: string };
		expect(last.kind).toBe("error");
		expect(last.message).not.toContain("/private/path");
		expect(last.message).toMatch(/send/i);
	});
	it("is settled when the run returns without finalizing", async () => {
		const { session, calls } = fakeSession();
		const outcome = await guardLocalTurn(
			session as never,
			async () => "unavailable" as const,
			options,
		);
		expect(outcome).toBe("failed");
		expect(calls.map((c) => c.state)).toEqual(["failed"]);
	});
	it("leaves a turn that finalized itself alone", async () => {
		const { session, calls } = fakeSession();
		const outcome = await guardLocalTurn(
			session as never,
			async (watched) => {
				await watched.finalize("completed", [], []);
				return "completed" as const;
			},
			options,
		);
		expect(outcome).toBe("completed");
		expect(calls.map((c) => c.state)).toEqual(["completed"]);
	});
	it("does not settle a turn another runner owns now", async () => {
		const { session, calls } = fakeSession();
		await expect(
			guardLocalTurn(
				session as never,
				async () => {
					throw new TurnBoxLeaseLost();
				},
				options,
			),
		).rejects.toBeInstanceOf(TurnBoxLeaseLost);
		expect(calls).toHaveLength(0);
	});
	it("names the turn as live only while it runs", async () => {
		const { session } = fakeSession();
		let seen = false;
		await guardLocalTurn(
			session as never,
			async () => {
				seen = liveLocalTurns.has("turn-1");
				return "completed" as const;
			},
			options,
		);
		expect(seen).toBe(true);
		expect(liveLocalTurns.has("turn-1")).toBe(false);
	});
});

describe("the no-progress watchdog", () => {
	it("defaults to ten minutes", () => {
		expect(LOCAL_TURN_SILENT_MS).toBe(10 * MIN);
	});
	it("ends a turn with no item, tool or child for the bound as failed, and the turn's run no longer writes", async () => {
		const { session, calls } = fakeSession();
		let watchedSession: typeof session | undefined;
		const done = guardLocalTurn(
			session as never,
			async (watched) => {
				watchedSession = watched as never;
				return never();
			},
			options,
		);
		await vi.advanceTimersByTimeAsync(9 * MIN);
		expect(calls).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(2 * MIN);
		await expect(done).resolves.toBe("failed");
		expect(calls).toHaveLength(1);
		expect(calls[0]?.state).toBe("failed");
		const last = calls[0]?.items.at(-1) as { kind: string; message: string };
		expect(last.kind).toBe("error");
		expect(last.message).toMatch(/no progress|stopped answering|silent/i);
		expect(session.cancelNow).toHaveBeenCalled();
		// The stuck run waking later cannot overwrite the settled turn.
		await watchedSession?.finalize("completed", []);
		expect(calls).toHaveLength(1);
	});
	it("keeps the items the turn had (in-progress ones fail with it)", async () => {
		const { session, calls } = fakeSession();
		const done = guardLocalTurn(
			session as never,
			async (watched) => {
				watched.publishProgress([
					{ kind: "userMessage", id: "u1", text: "hi" },
					{
						kind: "agentMessage",
						id: "a1",
						text: "part",
						status: "inProgress",
					},
				] as never);
				return never();
			},
			options,
		);
		await vi.advanceTimersByTimeAsync(12 * MIN);
		await done;
		const items = calls[0]?.items as { kind: string; status?: string }[];
		expect(items.map((i) => i.kind)).toEqual([
			"userMessage",
			"agentMessage",
			"error",
		]);
		expect(items[1]?.status).toBe("failed");
	});
	it("a new item restarts the silence", async () => {
		const { session, calls } = fakeSession();
		const done = guardLocalTurn(
			session as never,
			async (watched) => {
				for (let n = 1; n <= 3; n++) {
					await new Promise((r) => setTimeout(r, 8 * MIN));
					watched.publishProgress([
						{ kind: "agentMessage", id: "a1", text: "x".repeat(n) },
					] as never);
				}
				await watched.finalize("completed", [], []);
				return "completed" as const;
			},
			options,
		);
		await vi.advanceTimersByTimeAsync(26 * MIN);
		await expect(done).resolves.toBe("completed");
		expect(calls.map((c) => c.state)).toEqual(["completed"]);
	});
	it("does not count a progress write that changed nothing", async () => {
		const { session, calls } = fakeSession();
		const same = [{ kind: "agentMessage", id: "a1", text: "x" }];
		const done = guardLocalTurn(
			session as never,
			async (watched) => {
				watched.publishProgress(same as never);
				const beat = setInterval(
					() => watched.publishProgress(same as never),
					MIN,
				);
				await never();
				clearInterval(beat);
			},
			options,
		);
		await vi.advanceTimersByTimeAsync(12 * MIN);
		await expect(done).resolves.toBe("failed");
		expect(calls).toHaveLength(1);
	});
	it("never cuts a running command (an in-progress tool call), however long", async () => {
		const { session, calls } = fakeSession();
		let finish: () => void = () => undefined;
		const done = guardLocalTurn(
			session as never,
			async (watched) => {
				watched.publishProgress([
					{ kind: "commandExecution", id: "c1", status: "inProgress" },
				] as never);
				await new Promise<void>((r) => {
					finish = r;
				});
				await watched.finalize("completed", [], []);
				return "completed" as const;
			},
			options,
		);
		await vi.advanceTimersByTimeAsync(90 * MIN);
		expect(calls).toHaveLength(0);
		finish();
		await expect(done).resolves.toBe("completed");
	});
	it("never cuts a turn that holds live work (a model's child process), and counts the end as progress", async () => {
		const { session, calls } = fakeSession();
		let finish: () => void = () => undefined;
		const done = guardLocalTurn(
			session as never,
			async (watched) => {
				const release = watched.holdWork();
				await new Promise<void>((r) => {
					finish = r;
				});
				release();
				// Silent for 9 more minutes after the child ended: still within the bound.
				await new Promise((r) => setTimeout(r, 9 * MIN));
				await watched.finalize("completed", [], []);
				return "completed" as const;
			},
			options,
		);
		await vi.advanceTimersByTimeAsync(60 * MIN);
		expect(calls).toHaveLength(0);
		finish();
		await vi.advanceTimersByTimeAsync(10 * MIN);
		await expect(done).resolves.toBe("completed");
	});
	it("a Stop the stuck run never honours settles the turn as cancelled after a grace", async () => {
		const { session, calls } = fakeSession();
		const done = guardLocalTurn(
			session as never,
			async (watched) => {
				watched.publishProgress([
					{ kind: "commandExecution", id: "c1", status: "inProgress" },
				] as never);
				return never();
			},
			options,
		);
		await vi.advanceTimersByTimeAsync(2 * MIN);
		session.stop();
		await vi.advanceTimersByTimeAsync(30_000);
		expect(calls).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(2 * MIN);
		await expect(done).resolves.toBe("cancelled");
		expect(calls.map((c) => c.state)).toEqual(["cancelled"]);
	});
});
