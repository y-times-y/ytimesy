/**
 * Pure helpers for scripts/db-load-report.ts: LSN maths, formatting and the
 * verdict against the Supabase compute baselines. No database access here.
 */

/** Disk throughput baselines in MB/s per Supabase compute size (docs/scale-100-power-users.md). */
export const COMPUTE_BASELINES = [
	{ name: "Micro", diskMBps: 11 },
	{ name: "Small", diskMBps: 22 },
	{ name: "Medium", diskMBps: 39 },
] as const;

/** Pooler connections the baseline allows. */
export const POOLER_CONNECTION_BASELINE = 15;

/** Share of a baseline the WAL may use before the size no longer counts as comfortable. */
export const HEADROOM = 0.5;

/** Parses a pg_lsn text such as "16/B374D848" to a byte position. */
export function lsnToBytes(lsn: string): bigint {
	const match = /^([0-9A-Fa-f]+)\/([0-9A-Fa-f]+)$/.exec(lsn.trim());
	if (!match) throw new Error(`Not an LSN: ${lsn}`);
	return (BigInt(`0x${match[1]}`) << 32n) | BigInt(`0x${match[2]}`);
}

/** WAL bytes per second between two LSNs `seconds` apart. */
export function walBytesPerSecond(
	startLsn: string,
	endLsn: string,
	seconds: number,
): number {
	if (!(seconds > 0)) throw new Error("The window must be positive.");
	const delta = lsnToBytes(endLsn) - lsnToBytes(startLsn);
	if (delta < 0n) throw new Error("The end LSN is before the start LSN.");
	return Number(delta) / seconds;
}

export const mbps = (bytesPerSecond: number) => bytesPerSecond / 1_000_000;

export function formatBytes(bytes: number): string {
	const units = ["B", "KB", "MB", "GB", "TB"];
	let value = bytes;
	let i = 0;
	while (value >= 1000 && i < units.length - 1) {
		value /= 1000;
		i += 1;
	}
	return `${value.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

/** The smallest size whose baseline leaves the headroom, or null when none does. */
export function smallestComfortableSize(walMBps: number): string | null {
	for (const size of COMPUTE_BASELINES)
		if (walMBps <= size.diskMBps * HEADROOM) return size.name;
	return null;
}

export type Verdict = {
	level: "ok" | "warn" | "stop";
	lines: string[];
};

/**
 * WAL is only part of disk IO (data files and checkpoints add to it), which is
 * why the headroom is half the baseline. Over the Medium baseline is a stop.
 */
export function walVerdict(walMBps: number): Verdict {
	const lines = COMPUTE_BASELINES.map(
		(s) =>
			`  ${s.name}: ${((walMBps / s.diskMBps) * 100).toFixed(0)}% of ${s.diskMBps} MB/s`,
	);
	const fit = smallestComfortableSize(walMBps);
	const medium = COMPUTE_BASELINES[2].diskMBps;
	if (walMBps > medium)
		return {
			level: "stop",
			lines: [
				`WAL ${walMBps.toFixed(2)} MB/s is over even the Medium baseline: STOP.`,
				...lines,
			],
		};
	if (fit === null)
		return {
			level: "warn",
			lines: [
				`WAL ${walMBps.toFixed(2)} MB/s leaves no headroom on Medium.`,
				...lines,
			],
		};
	return {
		level: "ok",
		lines: [
			`WAL ${walMBps.toFixed(2)} MB/s: ${fit} or larger is comfortable.`,
			...lines,
		],
	};
}

export type ConnectionRow = { state: string | null; count: number };

export function connectionVerdict(
	total: number,
	maxConnections: number,
): Verdict {
	const pct = (total / maxConnections) * 100;
	const base = `${total} connections of ${maxConnections} (${pct.toFixed(0)}%); pooler baseline ${POOLER_CONNECTION_BASELINE}.`;
	if (pct >= 90)
		return { level: "stop", lines: [`${base} STOP: 90% or more.`] };
	if (total > POOLER_CONNECTION_BASELINE || pct >= 70)
		return { level: "warn", lines: [`${base} Above the baseline.`] };
	return { level: "ok", lines: [base] };
}

/** Strips literals so a statement can be shown and grouped without data or secrets. */
export function normalizeStatement(sql: string, max = 100): string {
	return sql
		.replace(/'(?:[^']|'')*'/g, "?")
		.replace(/\b\d+\b/g, "?")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, max);
}

/** Groups active statements from one snapshot by their normalized text. */
export function groupActive(
	rows: readonly { query: string | null; seconds: number }[],
): { statement: string; count: number; longestSeconds: number }[] {
	const groups = new Map<string, { count: number; longestSeconds: number }>();
	for (const r of rows) {
		const key = normalizeStatement(r.query ?? "");
		const g = groups.get(key) ?? { count: 0, longestSeconds: 0 };
		g.count += 1;
		g.longestSeconds = Math.max(g.longestSeconds, r.seconds);
		groups.set(key, g);
	}
	return [...groups.entries()]
		.map(([statement, g]) => ({ statement, ...g }))
		.sort((a, b) => b.count - a.count || b.longestSeconds - a.longestSeconds);
}

export function formatTable(
	rows: readonly Record<string, string | number>[],
): string {
	if (!rows.length) return "  (none)";
	const keys = Object.keys(rows[0] as object);
	const width = keys.map((k) =>
		Math.max(k.length, ...rows.map((r) => String(r[k]).length)),
	);
	const line = (cells: string[]) =>
		`  ${cells.map((c, i) => c.padEnd(width[i] as number)).join("  ")}`.trimEnd();
	return [
		line(keys),
		...rows.map((r) => line(keys.map((k) => String(r[k])))),
	].join("\n");
}
