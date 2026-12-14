/**
 * The desktop app's health per release (docs/quiet-failures.md, "Per
 * release"): quiet failures per active user, by version and kind, for the
 * daily summary, and the release gate the Desktop workflow's promote step runs
 * (scripts/desktop-release-gate.ts).
 */

/** One desktop version over a window: its active users and its errors by kind. */
export type DesktopReleaseRow = {
	readonly version: string;
	/** People whose paired computer was seen on this version in the window. */
	readonly activeUsers: number;
	readonly errors: number;
	readonly kinds: Readonly<Record<string, number>>;
};

/** The app's version as reported in either spelling ("desktop-0.2.0" or "0.2.0"). */
export function normalizeDesktopVersion(version: string) {
	return version.replace(/^desktop-/, "");
}

const numbers = (value: string) =>
	value.split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : part));

/** Release order: x.y.z by number; a pre-release comes before its release, its parts compared in turn. */
export function compareDesktopVersions(a: string, b: string): number {
	const [coreA = "", preA] = normalizeDesktopVersion(a).split(/-(.*)/s);
	const [coreB = "", preB] = normalizeDesktopVersion(b).split(/-(.*)/s);
	const x = numbers(coreA);
	const y = numbers(coreB);
	for (let i = 0; i < 3; i++) {
		const diff = Number(x[i] ?? 0) - Number(y[i] ?? 0);
		if (diff) return Math.sign(diff);
	}
	if (!preA && !preB) return 0;
	if (!preA) return 1;
	if (!preB) return -1;
	const p = numbers(preA);
	const q = numbers(preB);
	for (let i = 0; i < Math.max(p.length, q.length); i++) {
		const left = p[i];
		const right = q[i];
		if (left === undefined) return -1;
		if (right === undefined) return 1;
		if (left === right) continue;
		if (typeof left === "number" && typeof right === "number")
			return Math.sign(left - right);
		if (typeof left === "number") return -1;
		if (typeof right === "number") return 1;
		return left < right ? -1 : 1;
	}
	return 0;
}

const perUser = (row: { errors: number; activeUsers: number }) =>
	row.activeUsers > 0 ? row.errors / row.activeUsers : null;

const byKind = (kinds: Readonly<Record<string, number>>) =>
	Object.entries(kinds)
		.sort(([ka, a], [kb, b]) => b - a || ka.localeCompare(kb))
		.map(([kind, n]) => `${kind} ${n}`)
		.join(", ");

/** The summary's per-release table (Markdown), newest version first. */
export function desktopReleaseTable(rows: readonly DesktopReleaseRow[]) {
	if (rows.length === 0) return "No desktop release reported.";
	const sorted = [...rows].sort((a, b) =>
		compareDesktopVersions(b.version, a.version),
	);
	return [
		"| Version | Active users | Errors | Errors per user | By kind |",
		"| --- | ---: | ---: | ---: | --- |",
		...sorted.map((row) => {
			const rate = perUser(row);
			return `| ${row.version.replace(/[|\n\r]/g, " ").slice(0, 40)} | ${row.activeUsers} | ${row.errors} | ${rate === null ? "n/a" : rate.toFixed(2)} | ${byKind(row.kinds) || "none"} |`;
		}),
	].join("\n");
}

/**
 * "Clearly worse", written down: the candidate's errors per active user are at
 * least `ratio` times the previous version's AND at least `minDifference`
 * more per user, in the same window. Each kind is held to the same rule once
 * the candidate has `minKindErrors` of it. Either version with fewer than
 * `minUsers` active users is inconclusive: too few to block or to vouch for.
 */
export const RELEASE_GATE_DEFAULTS = {
	minUsers: 20,
	ratio: 1.5,
	minDifference: 0.5,
	minKindErrors: 5,
} as const;

export type ReleaseGateDecision = {
	readonly verdict: "pass" | "refuse" | "inconclusive";
	/** 1 only for a refusal without the override. */
	readonly exitCode: 0 | 1;
	readonly lines: readonly string[];
};

const rate = (value: number) => value.toFixed(2);

export function desktopReleaseGate(input: {
	readonly candidate: string;
	readonly previous: string | null;
	readonly rows: readonly DesktopReleaseRow[];
	readonly override: boolean;
	readonly hours?: number;
	readonly thresholds?: Partial<typeof RELEASE_GATE_DEFAULTS>;
}): ReleaseGateDecision {
	const t = { ...RELEASE_GATE_DEFAULTS, ...input.thresholds };
	const candidate = normalizeDesktopVersion(input.candidate);
	const previous = input.previous
		? normalizeDesktopVersion(input.previous)
		: null;
	const window = input.hours ? ` in the last ${input.hours} hours` : "";
	const done = (
		verdict: ReleaseGateDecision["verdict"],
		lines: string[],
	): ReleaseGateDecision => {
		if (verdict !== "refuse") return { verdict, exitCode: 0, lines };
		return input.override
			? {
					verdict,
					exitCode: 0,
					lines: [
						...lines,
						"Overridden by hand (override = true): promoting anyway.",
					],
				}
			: {
					verdict,
					exitCode: 1,
					lines: [
						...lines,
						"Not promoted. Look at the per-release summary; to promote anyway, run promote again with override = true.",
					],
				};
	};
	if (!previous)
		return done("inconclusive", [
			`No previous version to compare ${candidate} with: not checked.`,
		]);
	if (candidate === previous)
		return done("pass", [
			`${candidate} is the version the channel already serves: nothing to compare.`,
		]);
	if (compareDesktopVersions(candidate, previous) < 0)
		return done("pass", [
			`${candidate} is older than ${previous}: a rollback is never blocked.`,
		]);
	const find = (version: string) =>
		input.rows.find((row) => normalizeDesktopVersion(row.version) === version);
	const now = find(candidate) ?? {
		version: candidate,
		activeUsers: 0,
		errors: 0,
		kinds: {},
	};
	const before = find(previous) ?? {
		version: previous,
		activeUsers: 0,
		errors: 0,
		kinds: {},
	};
	const facts = [
		`${candidate}: ${now.activeUsers} active users, ${now.errors} errors${window}.`,
		`${previous}: ${before.activeUsers} active users, ${before.errors} errors${window}.`,
	];
	if (now.activeUsers < t.minUsers || before.activeUsers < t.minUsers)
		return done("inconclusive", [
			...facts,
			`Not enough users to judge (at least ${t.minUsers} on each version): not blocked, but nothing vouches for ${candidate} either.`,
		]);
	const worse = (a: number, b: number) =>
		a >= b * t.ratio && a - b >= t.minDifference;
	const problems: string[] = [];
	const a = now.errors / now.activeUsers;
	const b = before.errors / before.activeUsers;
	if (worse(a, b))
		problems.push(
			`All errors: ${rate(a)} errors per user on ${candidate} against ${rate(b)} for ${previous}.`,
		);
	for (const [kind, n] of Object.entries(now.kinds)) {
		if (n < t.minKindErrors) continue;
		const x = n / now.activeUsers;
		const y = (before.kinds[kind] ?? 0) / before.activeUsers;
		if (worse(x, y))
			problems.push(
				`${kind}: ${rate(x)} per user on ${candidate} against ${rate(y)} for ${previous}.`,
			);
	}
	if (problems.length)
		return done("refuse", [
			...facts,
			`${candidate} is clearly worse (at least ${t.ratio} times and ${t.minDifference} more errors per user):`,
			...problems.map((problem) => `- ${problem}`),
		]);
	return done("pass", [
		...facts,
		`${candidate} is not clearly worse than ${previous} (${rate(a)} against ${rate(b)} errors per user).`,
	]);
}

/** The version an update feed file (latest-mac.yml) serves, or null. */
export function feedVersion(yml: string): string | null {
	const match = yml.match(/^version:\s*['"]?([^'"\s]+)['"]?\s*$/m);
	const version = match?.[1] ?? "";
	return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version) ? version : null;
}
