// The budget comparison of `pnpm check:desktop-perf`: pure, so it is tested
// (perf-budget.test.ts) without an app. Lower is better for every metric.

export type Budget = {
	/** The key in measure.ts's results.json. */
	readonly result: string;
	/** Which number of that result is compared: the median, or the p95 (typing). */
	readonly stat: "median" | "p95";
	readonly unit: string;
	/** The ADEMark baseline of 2026-12-02, or null when this metric has no like-for-like baseline. */
	readonly baseline: number | null;
	/** The value this metric was last measured at when the budget was set. */
	readonly measured: number;
	/** Fails when the measured value is above this. */
	readonly budget: number;
	/** Why the budget is where it is (what slack, what noise). */
	readonly why: string;
};

export type BudgetFile = {
	readonly version: 1;
	readonly measuredOn: string;
	readonly machine: string;
	readonly metrics: Readonly<Record<string, Budget>>;
};

export type Row = {
	readonly metric: string;
	readonly unit: string;
	readonly budget: number;
	readonly value: number | null;
	readonly verdict: "ok" | "REGRESSED" | "MISSING";
};

type Results = Readonly<Record<string, unknown>>;

function statOf(results: Results, budget: Budget): number | null {
	const entry = results[budget.result];
	if (!entry || typeof entry !== "object") return null;
	const value = (entry as Record<string, unknown>)[budget.stat];
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** One row per budgeted metric. A metric the run did not produce is MISSING, which fails. */
export function compare(file: BudgetFile, results: Results): Row[] {
	return Object.entries(file.metrics).map(([metric, budget]) => {
		const value = statOf(results, budget);
		return {
			metric,
			unit: budget.unit,
			budget: budget.budget,
			value,
			verdict:
				value === null
					? "MISSING"
					: value > budget.budget
						? "REGRESSED"
						: "ok",
		};
	});
}

export const failed = (rows: readonly Row[]) =>
	rows.some((row) => row.verdict !== "ok");

/** A budget of `measured` plus the allowed slack, rounded up to a readable step. */
export function budgetFrom(measured: number, slack: number, step: number) {
	return Math.ceil((measured * (1 + slack)) / step) * step;
}

export function table(rows: readonly Row[]) {
	const header = ["metric", "now", "budget", "verdict"];
	const body = rows.map((row) => [
		row.metric,
		row.value === null ? "-" : `${format(row.value)} ${row.unit}`,
		`${format(row.budget)} ${row.unit}`,
		row.verdict,
	]);
	const widths = header.map((_, column) =>
		Math.max(header[column]!.length, ...body.map((line) => line[column]!.length)),
	);
	const line = (cells: readonly string[]) =>
		cells.map((cell, column) => cell.padEnd(widths[column]!)).join("  ");
	return [line(header), line(widths.map((w) => "-".repeat(w))), ...body.map(line)].join(
		"\n",
	);
}

function format(value: number) {
	return Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(2);
}
