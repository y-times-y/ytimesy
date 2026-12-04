import { afterEach, describe, expect, it, vi } from "vitest";
import {
	signalTurnQueued,
	waitForTurnQueued,
	waitingClaims,
} from "./turn-queue-signal";

afterEach(() => vi.useRealTimers());

describe("waitForTurnQueued", () => {
	it("resolves at once when a turn is queued, long before its time", async () => {
		vi.useFakeTimers();
		let woke = false;
		const waited = waitForTurnQueued(2_000).then(() => {
			woke = true;
		});
		await vi.advanceTimersByTimeAsync(100);
		expect(woke).toBe(false);
		expect(waitingClaims()).toBe(1);
		signalTurnQueued();
		await waited;
		expect(woke).toBe(true);
		expect(waitingClaims()).toBe(0);
	});

	it("wakes every waiting claim and keeps none registered", async () => {
		const all = Promise.all([
			waitForTurnQueued(60_000),
			waitForTurnQueued(60_000),
		]);
		expect(waitingClaims()).toBe(2);
		signalTurnQueued();
		await all;
		expect(waitingClaims()).toBe(0);
	});

	it("still ends at its time when nothing is queued", async () => {
		vi.useFakeTimers();
		let woke = false;
		const waited = waitForTurnQueued(2_000).then(() => {
			woke = true;
		});
		await vi.advanceTimersByTimeAsync(1_999);
		expect(woke).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		await waited;
		expect(woke).toBe(true);
		expect(waitingClaims()).toBe(0);
	});

	it("ends when the request aborts, and leaves nothing waiting", async () => {
		const controller = new AbortController();
		const waited = waitForTurnQueued(60_000, controller.signal);
		controller.abort();
		await waited;
		expect(waitingClaims()).toBe(0);
	});

	it("a signal with nobody waiting is not remembered", async () => {
		signalTurnQueued();
		vi.useFakeTimers();
		let woke = false;
		const waited = waitForTurnQueued(500).then(() => {
			woke = true;
		});
		await vi.advanceTimersByTimeAsync(499);
		expect(woke).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		await waited;
	});
});
