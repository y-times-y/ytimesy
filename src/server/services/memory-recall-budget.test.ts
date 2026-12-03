import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	DEFAULT_RECALL_BUDGET_MS,
	recallBudgetMs,
	withRecallBudget,
} from "./memory-recall-budget";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("gives memory recall 400 ms by default and takes an explicit budget (0 means no limit)", () => {
	expect(DEFAULT_RECALL_BUDGET_MS).toBe(400);
	expect(recallBudgetMs(undefined)).toBe(400);
	expect(recallBudgetMs("")).toBe(400);
	expect(recallBudgetMs("1500")).toBe(1500);
	expect(recallBudgetMs("0")).toBe(0);
	// Anything that is not a whole number of milliseconds falls back.
	for (const bad of ["abc", "-5", "2.5"])
		expect(recallBudgetMs(bad), bad).toBe(400);
});

it("returns what recall produced when it is ready within the budget", async () => {
	const skipped = vi.fn();
	const work = new Promise<string>((resolve) =>
		setTimeout(() => resolve("memory"), 300),
	);
	const answered = withRecallBudget(work, 400, skipped);
	await vi.advanceTimersByTimeAsync(300);
	expect(await answered).toBe("memory");
	expect(skipped).not.toHaveBeenCalled();
});

it("answers undefined and reports it when recall is not ready in time, and ignores what it later does", async () => {
	const skipped = vi.fn();
	let finish: (value: string) => void = () => {};
	const slow = new Promise<string>((resolve) => (finish = resolve));
	const answered = withRecallBudget(slow, 400, skipped);
	await vi.advanceTimersByTimeAsync(400);
	expect(await answered).toBeUndefined();
	expect(skipped).toHaveBeenCalledWith(400);
	finish("too late");
	await vi.advanceTimersByTimeAsync(0);
	// A failure after the budget is swallowed, not an unhandled rejection.
	const failing = new Promise<string>((_, reject) =>
		setTimeout(() => reject(new Error("late")), 900),
	);
	const late = withRecallBudget(failing, 400, skipped);
	await vi.advanceTimersByTimeAsync(1000);
	expect(await late).toBeUndefined();
});

it("passes a failure within the budget on, as before, and never limits when the budget is 0", async () => {
	await expect(
		withRecallBudget(Promise.reject(new Error("broken")), 400),
	).rejects.toThrow("broken");
	const slow = new Promise<string>((resolve) =>
		setTimeout(() => resolve("eventually"), 5_000),
	);
	const unlimited = withRecallBudget(slow, 0);
	await vi.advanceTimersByTimeAsync(5_000);
	expect(await unlimited).toBe("eventually");
});
