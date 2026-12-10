/**
 * The pure rules behind how an inline artifact card looks (artifact-block.tsx):
 * which cells are statuses and their tone, what a stat's delta means, how a
 * chart's numbers are written, and which points carry a value label. No
 * rendering here, so each rule has a plain test.
 */

export type StatusTone =
	| "success"
	| "danger"
	| "attention"
	| "info"
	| "neutral";

const TONES: Record<StatusTone, readonly string[]> = {
	success: [
		"done",
		"complete",
		"completed",
		"merged",
		"ok",
		"okay",
		"pass",
		"passed",
		"passing",
		"success",
		"succeeded",
		"shipped",
		"live",
		"healthy",
		"resolved",
		"approved",
		"ready",
		"deployed",
		"fixed",
		"green",
	],
	danger: [
		"failed",
		"failing",
		"fail",
		"error",
		"errored",
		"blocked",
		"rejected",
		"critical",
		"down",
		"broken",
		"red",
		"crashed",
		"outage",
	],
	attention: [
		"needs you",
		"needs input",
		"needs review",
		"needs attention",
		"waiting",
		"waiting on you",
		"in review",
		"review",
		"at risk",
		"warning",
		"stale",
		"paused",
		"degraded",
		"yellow",
		"action needed",
	],
	info: [
		"running",
		"in progress",
		"open",
		"active",
		"building",
		"started",
		"working",
		"deploying",
		"syncing",
		"new",
	],
	neutral: [
		"queued",
		"closed",
		"pending",
		"todo",
		"to do",
		"draft",
		"idle",
		"skipped",
		"backlog",
		"cancelled",
		"canceled",
		"unknown",
		"n/a",
		"none",
	],
};

const LOOKUP = new Map<string, StatusTone>();
for (const tone of Object.keys(TONES) as StatusTone[])
	for (const word of TONES[tone]) LOOKUP.set(word, tone);

const normalize = (value: string) =>
	value
		.toLowerCase()
		.replace(/[_-]+/g, " ")
		.replace(/[^a-z0-9/ ]+/g, "")
		.replace(/\s+/g, " ")
		.trim();

/** The tone of a status word ("Needs you", "merged", "in_progress"), or null when it is not one. */
export function statusTone(value: unknown): StatusTone | null {
	if (typeof value !== "string") return null;
	const text = normalize(value);
	const known = LOOKUP.get(text);
	if (known) return known;
	// "Needs decision", "Waiting on you": a short phrase that starts with one of these asks for the person.
	if (text.length <= 28 && /^(needs|waiting|awaiting|blocked)\b/.test(text))
		return text.startsWith("blocked") ? "danger" : "attention";
	return null;
}

/**
 * Which columns hold statuses: at least 60% of the filled cells are known
 * status words and there are few distinct values (a column of free text that
 * happens to contain "open" is not one).
 */
export function statusColumns(
	columns: readonly string[],
	rows: readonly (readonly (string | number | null)[])[],
): boolean[] {
	return columns.map((_, c) => {
		const cells = rows
			.map((row) => row[c])
			.filter((cell): cell is string => typeof cell === "string" && !!cell);
		if (cells.length < 1) return false;
		const known = cells.filter((cell) => statusTone(cell) !== null).length;
		const distinct = new Set(cells.map(normalize)).size;
		return known / cells.length >= 0.6 && distinct <= 8;
	});
}

export type DeltaTone = "up" | "down" | "flat";

/** A stat's delta as a direction and the text without its sign ("+18%" is up, "18%"). */
export function parseDelta(delta: string): { tone: DeltaTone; text: string } {
	const trimmed = delta.trim();
	const first = trimmed[0] ?? "";
	if (first === "+" || first === "↑")
		return { tone: "up", text: trimmed.slice(1).trim() || trimmed };
	if (first === "-" || first === "−" || first === "↓")
		return { tone: "down", text: trimmed.slice(1).trim() || trimmed };
	return { tone: "flat", text: trimmed };
}

/** Compact: 950, 1.2k, 4.5M. */
export function compactNumber(value: number): string {
	const abs = Math.abs(value);
	if (abs < 1000)
		return String(Math.round(value * 100) / 100).replace(/\.0+$/, "");
	return value.toLocaleString("en-US", {
		notation: "compact",
		maximumFractionDigits: 1,
	});
}

export type ValueFormat = {
	/** Short, for an axis or a bar label ("$4.2", "1.2k", "35%"). */
	short: (value: number) => string;
	/** Exact, for a tooltip ("$1,240.50"). */
	exact: (value: number) => string;
};

const MONEY =
	/\busd\b|\$|\bcost|revenue|price|spend|\bdollars?\b|\bmrr\b|\barr\b/i;
const PERCENT = /%|\bpercent|\bpct\b|\bshare\b/i;

/** How a chart's numbers are written, from the series name and the card's title. */
export function valueFormat(...hints: string[]): ValueFormat {
	const text = hints.join(" ");
	const money = MONEY.test(text);
	const percent = !money && PERCENT.test(text);
	const prefix = money ? "$" : "";
	const suffix = percent ? "%" : "";
	const sign = (value: number, body: string) =>
		value < 0
			? `-${prefix}${body.replace("-", "")}${suffix}`
			: `${prefix}${body}${suffix}`;
	return {
		short: (value) => sign(value, compactNumber(value)),
		exact: (value) =>
			sign(value, value.toLocaleString("en-US", { maximumFractionDigits: 2 })),
	};
}

/** How many labels to skip so each of `count` labels has room: show every n-th. */
export function labelEvery(
	labels: readonly string[],
	step: number,
	charWidth = 6,
): number {
	const longest = Math.max(
		1,
		...labels.map((label) => Math.min(label.length, 10)),
	);
	const need = longest * charWidth + 10;
	return Math.max(1, Math.ceil(need / Math.max(1, step)));
}

/**
 * The points that carry a value label. Bars: every bar while there are few,
 * else the peak. Lines: the last point and the peak. A chart that is read,
 * not decoded, labels what matters and nothing else.
 */
export function labelledPoints(
	type: "bar" | "line",
	values: readonly number[],
	seriesCount: number,
): Set<number> {
	const peak = values.reduce(
		(best, v, i) => (v > (values[best] ?? Number.NEGATIVE_INFINITY) ? i : best),
		0,
	);
	if (type === "bar")
		return values.length * seriesCount <= 8
			? new Set(values.map((_, i) => i))
			: new Set([peak]);
	return new Set([values.length - 1, peak]);
}
