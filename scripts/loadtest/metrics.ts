// Metric aggregation, thresholds and report formatting: pure, unit-tested.

/** The largest value; a long run has more than one call's arguments can hold. */
export function largest(values: readonly number[]): number {
	return values.length
		? values.reduce((most, value) => Math.max(most, value))
		: Number.NaN;
}

/** Percentile `p` (0-100) of the samples, nearest rank; NaN for none. */
export function percentile(samples: readonly number[], p: number): number {
	if (!samples.length) return Number.NaN;
	const sorted = [...samples].sort((a, b) => a - b);
	const rank = Math.min(
		sorted.length - 1,
		Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
	);
	return sorted[rank];
}

export const mean = (samples: readonly number[]) =>
	samples.length
		? samples.reduce((sum, value) => sum + value, 0) / samples.length
		: Number.NaN;

export type Summary = {
	readonly count: number;
	readonly errors: number;
	readonly p50: number;
	readonly p95: number;
	readonly p99: number;
	readonly max: number;
	readonly perSecond: number;
};

/** Latency samples (ms) and error counts per named statement or operation kind. */
export class Recorder {
	private readonly samples = new Map<string, number[]>();
	private readonly errors = new Map<string, number>();
	private startedAt = Date.now();

	reset(now = Date.now()) {
		this.samples.clear();
		this.errors.clear();
		this.startedAt = now;
	}

	record(kind: string, ms: number) {
		const list = this.samples.get(kind);
		if (list) list.push(ms);
		else this.samples.set(kind, [ms]);
	}

	error(kind: string) {
		this.errors.set(kind, (this.errors.get(kind) ?? 0) + 1);
	}

	kinds() {
		return [...new Set([...this.samples.keys(), ...this.errors.keys()])].sort();
	}

	values(kind: string): readonly number[] {
		return this.samples.get(kind) ?? [];
	}

	summary(kind: string, now = Date.now()): Summary {
		const values = this.values(kind);
		const seconds = Math.max(0.001, (now - this.startedAt) / 1000);
		return {
			count: values.length,
			errors: this.errors.get(kind) ?? 0,
			p50: percentile(values, 50),
			p95: percentile(values, 95),
			p99: percentile(values, 99),
			max: largest(values),
			perSecond: values.length / seconds,
		};
	}
}

/** Operation kinds that write to the database (the p95 threshold covers these). */
export const WRITE_KINDS: ReadonlySet<string> = new Set([
	"enqueue",
	"claim",
	"progress",
	"checkpoint",
	"finalize",
	"renew",
	"sweep",
	"job.insert",
	"job.claim",
	"job.finish",
]);

export type Thresholds = {
	/** p95 of every write operation, ms. */
	readonly writeP95Ms: number;
	/** The last write of an answer: once per answer, after its text is shown. */
	readonly finalizeP95Ms: number;
	/** The longest wait for a pooled connection, ms. */
	readonly connectionWaitMs: number;
	/** Mean CPU as a share of the container's CPU limit. */
	readonly cpuShare: number;
	/** Peak memory as a share of the limit (no OOM kill, no swap-like pressure). */
	readonly memoryShare: number;
};

export const DEFAULT_THRESHOLDS: Thresholds = {
	writeP95Ms: 200,
	finalizeP95Ms: 300,
	connectionWaitMs: 1_000,
	cpuShare: 0.7,
	memoryShare: 0.9,
};

export type RunFacts = {
	readonly writeP95Worst: { readonly kind: string; readonly ms: number } | null;
	readonly finalizeP95Ms: number | null;
	readonly connectionWaitMaxMs: number;
	readonly cpuShareMean: number;
	readonly memoryShareMax: number;
	readonly oomKilled: boolean;
	/** Operations that failed (timeouts, lost connections, lease errors). */
	readonly errors: number;
	/** The load generator itself was saturated: the numbers understate the load. */
	readonly generatorSaturated: boolean;
};

export type Check = {
	readonly name: string;
	readonly pass: boolean;
	readonly value: string;
	readonly limit: string;
};

export function evaluate(facts: RunFacts, limits: Thresholds): Check[] {
	const ms = (value: number) => `${Math.round(value)} ms`;
	const percent = (value: number) => `${(value * 100).toFixed(0)}%`;
	return [
		{
			name: "write p95",
			pass: !facts.writeP95Worst || facts.writeP95Worst.ms < limits.writeP95Ms,
			value: facts.writeP95Worst
				? `${ms(facts.writeP95Worst.ms)} (${facts.writeP95Worst.kind})`
				: "no writes",
			limit: `< ${ms(limits.writeP95Ms)}`,
		},
		{
			name: "last write p95",
			pass:
				facts.finalizeP95Ms === null ||
				facts.finalizeP95Ms < limits.finalizeP95Ms,
			value:
				facts.finalizeP95Ms === null ? "no answers" : ms(facts.finalizeP95Ms),
			limit: `< ${ms(limits.finalizeP95Ms)}`,
		},
		{
			name: "connection wait",
			pass: facts.connectionWaitMaxMs < limits.connectionWaitMs,
			value: ms(facts.connectionWaitMaxMs),
			limit: `< ${ms(limits.connectionWaitMs)}`,
		},
		{
			name: "CPU (mean of limit)",
			pass: facts.cpuShareMean < limits.cpuShare,
			value: percent(facts.cpuShareMean),
			limit: `< ${percent(limits.cpuShare)}`,
		},
		{
			name: "memory (peak of limit)",
			pass: !facts.oomKilled && facts.memoryShareMax < limits.memoryShare,
			value: facts.oomKilled ? "OOM killed" : percent(facts.memoryShareMax),
			limit: `< ${percent(limits.memoryShare)}, no OOM`,
		},
		{
			name: "errors",
			pass: facts.errors === 0,
			value: String(facts.errors),
			limit: "0",
		},
	];
}

/** A run counts only when every check passes and the generator kept up. */
export const passed = (checks: readonly Check[], facts: RunFacts) =>
	checks.every((check) => check.pass) && !facts.generatorSaturated;

/** WAL bytes per second from (time ms, LSN bytes) samples: last minus first over elapsed. */
export function walRate(
	points: readonly { readonly at: number; readonly bytes: number }[],
): number {
	if (points.length < 2) return Number.NaN;
	const first = points[0];
	const last = points[points.length - 1];
	const seconds = (last.at - first.at) / 1000;
	return seconds > 0 ? (last.bytes - first.bytes) / seconds : Number.NaN;
}

/** Postgres LSN text "16/B374D848" to a byte count. */
export function lsnBytes(lsn: string): number {
	const [high, low] = lsn.split("/");
	return Number.parseInt(high, 16) * 2 ** 32 + Number.parseInt(low, 16);
}

export const formatMs = (value: number) =>
	Number.isFinite(value)
		? value >= 100
			? value.toFixed(0)
			: value.toFixed(1)
		: "-";

/** A plain-text table with right-aligned columns after the first. */
export function textTable(
	header: readonly string[],
	rows: readonly (readonly string[])[],
): string {
	const widths = header.map((cell, column) =>
		Math.max(cell.length, ...rows.map((row) => (row[column] ?? "").length)),
	);
	const line = (row: readonly string[]) =>
		row
			.map((cell, column) =>
				column === 0
					? cell.padEnd(widths[column])
					: cell.padStart(widths[column]),
			)
			.join("  ");
	return [
		line(header),
		widths.map((width) => "-".repeat(width)).join("  "),
		...rows.map(line),
	].join("\n");
}

export function markdownTable(
	header: readonly string[],
	rows: readonly (readonly string[])[],
): string {
	return [
		`| ${header.join(" | ")} |`,
		`| ${header.map((_, column) => (column === 0 ? "---" : "---:")).join(" | ")} |`,
		...rows.map((row) => `| ${row.join(" | ")} |`),
	].join("\n");
}

/**
 * How many users a size carries: the largest user count of a sweep that
 * passed every check at it and every smaller count (a pass above a fail does
 * not count). Zero when even the smallest count failed.
 */
export function usersCarried(
	cells: readonly { readonly users: number; readonly pass: boolean }[],
): number {
	let carried = 0;
	for (const cell of [...cells].sort((a, b) => a.users - b.users)) {
		if (!cell.pass) break;
		carried = cell.users;
	}
	return carried;
}
