import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { wakingNoticeWatch } from "./waking-notice";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const notice = () => ({
	begin: vi.fn(async () => {}),
	end: vi.fn(async () => {}),
});

it("says so once a machine takes longer than a moment to run, and clears it after", async () => {
	const told = notice();
	const watch = wakingNoticeWatch();
	watch.watch(told);
	await vi.advanceTimersByTimeAsync(1_000);
	expect(told.begin).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(39_000);
	expect(told.begin).toHaveBeenCalledTimes(1);
	watch.running();
	await vi.advanceTimersByTimeAsync(60_000);
	expect(told.begin).toHaveBeenCalledTimes(1);
	expect(told.end).not.toHaveBeenCalled();
	await watch.settle();
	expect(told.end).toHaveBeenCalledTimes(1);
});

it("writes nothing for a machine that runs and is ready quickly", async () => {
	const told = notice();
	const watch = wakingNoticeWatch();
	watch.watch(told);
	watch.running();
	await vi.advanceTimersByTimeAsync(2_500);
	await watch.settle();
	await vi.advanceTimersByTimeAsync(10_000);
	expect(told.begin).not.toHaveBeenCalled();
	expect(told.end).not.toHaveBeenCalled();
});

it("says so for a machine that runs at once but is slow to be usable", async () => {
	const told = notice();
	const watch = wakingNoticeWatch();
	watch.watch(told);
	watch.running();
	await vi.advanceTimersByTimeAsync(5_000);
	expect(told.begin).toHaveBeenCalledTimes(1);
	await watch.settle();
	expect(told.end).toHaveBeenCalledTimes(1);
});

it("never fails the wait when a write fails", async () => {
	const told = notice();
	told.begin.mockRejectedValueOnce(new Error("db down"));
	told.end.mockRejectedValueOnce(new Error("db down"));
	const watch = wakingNoticeWatch();
	watch.watch(told);
	await vi.advanceTimersByTimeAsync(2_000);
	await expect(watch.settle()).resolves.toBeUndefined();
	expect(told.end).toHaveBeenCalledTimes(1);
});
