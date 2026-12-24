import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { oneAtATime } from "./one-at-a-time";

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

/** A job whose runs end when the test says so. */
function heldJob() {
	const ends: (() => void)[] = [];
	let running = 0;
	let most = 0;
	const job = () => {
		running++;
		most = Math.max(most, running);
		return new Promise<void>((resolve) => {
			ends.push(() => {
				running--;
				resolve();
			});
		});
	};
	return { job, ends, most: () => most };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

it("runs one at a time, and once more after it however many asked meanwhile", async () => {
	const held = heldJob();
	const ask = oneAtATime(held.job, 30_000);
	ask();
	ask();
	ask();
	await settle();
	expect(held.ends).toHaveLength(1);
	held.ends[0]?.();
	await settle();
	expect(held.ends).toHaveLength(2);
	held.ends[1]?.();
	await settle();
	expect(held.ends).toHaveLength(2);
	expect(held.most()).toBe(1);
	// Idle again: the next ask runs at once.
	ask();
	expect(held.ends).toHaveLength(3);
});

it("never loses an ask: not after a failed run, nor behind one that never ends", async () => {
	let runs = 0;
	const ask = oneAtATime(async () => {
		runs++;
		if (runs === 1) throw new Error("offline");
		if (runs === 2) await new Promise(() => undefined);
	}, 30_000);
	ask();
	await settle();
	ask();
	ask();
	await settle();
	expect(runs).toBe(2);
	await vi.advanceTimersByTimeAsync(30_000);
	expect(runs).toBe(3);
});
