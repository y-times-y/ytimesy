import { describe, expect, it } from "vitest";
import {
	type BudgetFile,
	budgetFrom,
	compare,
	failed,
	table,
} from "./perf-budget";

const file: BudgetFile = {
	version: 1,
	measuredOn: "2026-12-05",
	machine: "test",
	metrics: {
		cold: {
			result: "cold_start_s",
			stat: "median",
			unit: "s",
			baseline: 0.66,
			measured: 0.68,
			budget: 0.76,
			why: "test",
		},
		typing: {
			result: "typing",
			stat: "p95",
			unit: "ms",
			baseline: null,
			measured: 24,
			budget: 40,
			why: "test",
		},
	},
};

describe("compare", () => {
	it("passes at and under the budget", () => {
		const rows = compare(file, {
			cold_start_s: { median: 0.76 },
			typing: { p95: 16 },
		});
		expect(rows.map((row) => row.verdict)).toEqual(["ok", "ok"]);
		expect(failed(rows)).toBe(false);
	});

	it("fails when a metric is over its budget", () => {
		const rows = compare(file, {
			cold_start_s: { median: 0.9 },
			typing: { p95: 16 },
		});
		expect(rows[0]?.verdict).toBe("REGRESSED");
		expect(failed(rows)).toBe(true);
	});

	it("fails when a metric was not produced (a broken run must not pass)", () => {
		const rows = compare(file, { cold_start_s: { median: 0.6 } });
		expect(rows[1]?.verdict).toBe("MISSING");
		expect(failed(rows)).toBe(true);
	});

	it("treats a non-number as missing", () => {
		const rows = compare(file, {
			cold_start_s: { median: Number.NaN },
			typing: { p95: "fast" },
		});
		expect(rows.map((row) => row.verdict)).toEqual(["MISSING", "MISSING"]);
	});
});

describe("budgetFrom", () => {
	it("adds the slack and rounds up to the step", () => {
		expect(budgetFrom(0.66, 0.15, 0.01)).toBeCloseTo(0.76);
		expect(budgetFrom(460, 0.15, 5)).toBe(530);
	});
});

describe("table", () => {
	it("prints one line per metric with the verdict", () => {
		const text = table(compare(file, { cold_start_s: { median: 0.9 } }));
		expect(text).toContain("REGRESSED");
		expect(text).toContain("MISSING");
	});
});
