import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { trailingThrottle } from "./trailing-throttle";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("runs at once, then at most once per window, with a last run after a burst", () => {
	const run = vi.fn();
	const throttled = trailingThrottle(run, 1000);
	throttled();
	expect(run).toHaveBeenCalledTimes(1);
	throttled();
	throttled();
	expect(run).toHaveBeenCalledTimes(1);
	vi.advanceTimersByTime(1000);
	expect(run).toHaveBeenCalledTimes(2);
	// Nothing more was asked, so nothing more runs.
	vi.advanceTimersByTime(5000);
	expect(run).toHaveBeenCalledTimes(2);
});

it("cancel drops a run that was waiting", () => {
	const run = vi.fn();
	const throttled = trailingThrottle(run, 1000);
	throttled();
	throttled();
	throttled.cancel();
	vi.advanceTimersByTime(5000);
	expect(run).toHaveBeenCalledTimes(1);
});
