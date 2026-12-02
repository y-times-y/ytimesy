import { expect, it, vi } from "vitest";
import { recordClaudePlanReading } from "./claude-subscription";

const usage = {
	status: "allowed_warning",
	resetsAt: null,
	readAt: 1,
	windows: [
		{ id: "5h", usedPercent: 91, resetsAt: null },
		{ id: "7d", usedPercent: 32, resetsAt: null },
	],
} as const;

it("stores the 5-hour and weekly percentages with the status, once per change", async () => {
	const query = vi.fn(async () => ({ rows: [] }));
	await recordClaudePlanReading("u1", usage as never, { query } as never);
	const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]];
	expect(sql).toContain("not exists");
	expect(params).toEqual(["u1", "allowed_warning", 91, 32]);
});

it("never fails the caller", async () => {
	const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
	const query = vi.fn(async () => {
		throw new Error("down");
	});
	await expect(
		recordClaudePlanReading("u1", usage as never, { query } as never),
	).resolves.toBeUndefined();
	error.mockRestore();
});
