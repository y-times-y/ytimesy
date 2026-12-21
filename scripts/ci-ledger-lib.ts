/**
 * The flake ledger's pure part: read a journey job's log, add up many runs.
 * `scripts/ci-ledger.ts` fetches (gh) and prints; this file has no I/O so the
 * numbers are tested on recorded logs (tests/fixtures/ci-ledger).
 */

export type Platform = "linux" | "mac";
export type JourneyStatus = "pass" | "fail";

export interface JourneyResult {
	/** Journey file name without directory and `.e2e.ts`. */
	journey: string;
	test: string;
	status: JourneyStatus;
	/** First assertion line of a failed test (empty for a pass). */
	assertion: string;
}

export interface LedgerJob {
	jobId: number;
	/** `journeys (2)` is macOS, `linux / journeys (2)` and `linux-advisory / journeys (2)` are Linux. */
	name: string;
	conclusion: "success" | "failure";
	results: JourneyResult[];
}

export interface LedgerRun {
	runId: number;
	sha: string;
	createdAt: string;
	jobs: LedgerJob[];
}

export interface Row {
	/** Journey name, or `shard N` for a shard row. */
	name: string;
	platform: Platform;
	runsSeen: number;
	failures: number;
	/** Percent, one decimal. */
	passRate: number;
	lastFailureRun: number | null;
	assertion: string;
	/** Run ids that failed, newest first. */
	failedRuns: number[];
}

export interface Ledger {
	runs: { runId: number; sha: string; createdAt: string }[];
	journeys: Row[];
	shards: Row[];
}

// eslint-disable-next-line no-control-regex
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const JOURNEY_LINE =
	/^\s*(✓|×|↓)\s+packages\/desktop\/e2e\/journeys\/([^\s]+?)\.e2e\.ts\s+>\s+(.*)$/;

const ASSERTION_MAX = 140;

function clean(line: string): string {
	// Job logs carry a timestamp prefix and colour codes.
	return line
		.replace(/^\uFEFF/, "")
		.replace(ANSI, "")
		.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z /, "");
}

/** The results of every journey test a job's log reports (skipped ones left out). */
export function parseJobLog(log: string): JourneyResult[] {
	const lines = log.split("\n").map(clean);
	const out: JourneyResult[] = [];
	for (let i = 0; i < lines.length; i++) {
		const m = lines[i].match(JOURNEY_LINE);
		if (!m || m[1] === "↓") continue;
		const test = m[3].replace(/\s+\d+ms$/, "").trim();
		let assertion = "";
		if (m[1] === "×") {
			// The reporter prints `→ <message>` under a failed test; a
			// timeout may only appear in the FAIL block further down.
			for (let k = i + 1; k < Math.min(i + 4, lines.length); k++) {
				const a = lines[k].match(/^\s*→\s+(.*)$/);
				if (a) {
					assertion = a[1].trim();
					break;
				}
			}
			if (!assertion) {
				const marker = `FAIL  packages/desktop/e2e/journeys/${m[2]}.e2e.ts > `;
				const at = lines.findIndex((l) => l.includes(marker));
				if (at >= 0) {
					const e = lines
						.slice(at + 1, at + 8)
						.find((l) => /(Error|Timeout|expected)/.test(l));
					assertion = e?.trim() ?? "";
				}
			}
			if (!assertion) assertion = "(no assertion line in the log)";
		}
		out.push({
			journey: m[2],
			test,
			status: m[1] === "✓" ? "pass" : "fail",
			assertion: assertion.slice(0, ASSERTION_MAX),
		});
	}
	return out;
}

export function platformOf(jobName: string): Platform {
	return /^linux[\w-]* \/ /.test(jobName) ? "linux" : "mac";
}

/** The job set a shard belongs to: `linux`, `linux-advisory` or `mac`. */
export const setOf = (jobName: string) =>
	jobName.includes(" / ") ? jobName.split(" / ")[0] : "mac";

const shardOf = (jobName: string) =>
	`${setOf(jobName)} shard ${jobName.match(/\((\d+)\)\s*$/)?.[1] ?? "?"}`;

function row(name: string, platform: Platform, seen: Map<number, string>): Row {
	// seen: run id -> "" (passed) or the failure's assertion.
	const failedRuns = [...seen.entries()]
		.filter(([, a]) => a !== "")
		.map(([id]) => id)
		.sort((a, b) => b - a);
	const runsSeen = seen.size;
	return {
		name,
		platform,
		runsSeen,
		failures: failedRuns.length,
		passRate: runsSeen
			? Math.round(((runsSeen - failedRuns.length) / runsSeen) * 1000) / 10
			: 100,
		lastFailureRun: failedRuns[0] ?? null,
		assertion: failedRuns.length ? (seen.get(failedRuns[0]) ?? "") : "",
		failedRuns,
	};
}

/** Add up finished runs (newest first or any order): one row per journey and platform, one per shard and platform. */
export function buildLedger(runs: LedgerRun[]): Ledger {
	const journeys = new Map<string, Map<number, string>>();
	const shards = new Map<string, Map<number, string>>();
	const mark = (
		into: Map<string, Map<number, string>>,
		key: string,
		runId: number,
		assertion: string | null,
	) => {
		const m = into.get(key) ?? new Map<number, string>();
		// A failure outranks a pass in the same run (two tests of one journey).
		if (assertion !== null) {
			if (!m.get(runId)) m.set(runId, assertion || "(failed)");
		} else if (!m.has(runId)) m.set(runId, "");
		into.set(key, m);
	};
	for (const run of runs) {
		for (const job of run.jobs) {
			const platform = platformOf(job.name);
			const shardKey = `${platform}|${shardOf(job.name)}`;
			let shardAssertion: string | null = null;
			for (const r of job.results) {
				const key = `${platform}|${r.journey}`;
				if (r.status === "fail") {
					mark(journeys, key, run.runId, r.assertion);
					shardAssertion ??= `${r.journey}: ${r.assertion}`;
				} else mark(journeys, key, run.runId, null);
			}
			if (job.conclusion === "failure" && shardAssertion === null) {
				shardAssertion =
					"(shard failed with no journey failure in the log: timeout or runner)";
			}
			mark(shards, shardKey, run.runId, shardAssertion);
		}
	}
	const toRows = (m: Map<string, Map<number, string>>): Row[] =>
		[...m.entries()]
			.map(([k, v]) => {
				const [platform, name] = k.split("|") as [Platform, string];
				return row(name, platform, v);
			})
			.sort(
				(a, b) =>
					a.passRate - b.passRate ||
					a.platform.localeCompare(b.platform) ||
					a.name.localeCompare(b.name, undefined, { numeric: true }),
			);
	return {
		runs: runs.map((r) => ({
			runId: r.runId,
			sha: r.sha,
			createdAt: r.createdAt,
		})),
		journeys: toRows(journeys),
		shards: toRows(shards),
	};
}

const pad = (s: string, n: number) => s.padEnd(n);

function plainTable(title: string, rows: Row[]): string {
	const head = [
		"name",
		"platform",
		"seen",
		"fail",
		"pass%",
		"last fail run",
		"assertion",
	];
	const body = rows.map((r) => [
		r.name,
		r.platform,
		String(r.runsSeen),
		String(r.failures),
		r.passRate.toFixed(1),
		r.lastFailureRun ? String(r.lastFailureRun) : "-",
		r.assertion,
	]);
	const w = head.map((h, i) =>
		Math.max(h.length, ...body.map((b) => (i === 6 ? 0 : b[i].length))),
	);
	const line = (c: string[]) =>
		c.map((x, i) => (i === 6 ? x : pad(x, w[i]))).join("  ");
	return [`${title}`, line(head), ...body.map(line)].join("\n");
}

export function renderText(l: Ledger): string {
	const span = l.runs.length
		? `${l.runs.length} finished runs, ${l.runs[l.runs.length - 1].createdAt.slice(0, 10)} to ${l.runs[0].createdAt.slice(0, 10)}`
		: "no finished runs";
	return [
		`Flake ledger: ${span}`,
		"",
		plainTable("Journeys (worst first)", l.journeys),
		"",
		plainTable("Shards", l.shards),
	].join("\n");
}

const md = (s: string) => s.replace(/\|/g, "\\|").replace(/`/g, "'");

function mdTable(rows: Row[]): string {
	return [
		"| name | platform | seen | fail | pass % | last fail run | assertion |",
		"|---|---|---:|---:|---:|---|---|",
		...rows.map(
			(r) =>
				`| ${md(r.name)} | ${r.platform} | ${r.runsSeen} | ${r.failures} | ${r.passRate.toFixed(1)} | ${r.lastFailureRun ?? "-"} | ${md(r.assertion)} |`,
		),
	].join("\n");
}

/** Markdown for $GITHUB_STEP_SUMMARY: journeys that ever failed, then every shard. */
export function renderMarkdown(l: Ledger): string {
	const flaky = l.journeys.filter((r) => r.failures > 0);
	return [
		`### Flake ledger (${l.runs.length} finished main runs)`,
		"",
		`#### Journeys with a failure (${flaky.length} of ${l.journeys.length} rows)`,
		"",
		flaky.length ? mdTable(flaky) : "None.",
		"",
		"#### Shards",
		"",
		mdTable(l.shards),
		"",
	].join("\n");
}

export interface AdvisoryFailure {
	journey: string;
	platform: Platform;
	set: string;
	assertion: string;
	/** The ledger line: failures of the journey in the main runs the ledger covers. */
	ledger: string;
}

/**
 * The advisory report of one run: each journey that failed in an advisory job
 * set, with its ledger line. `advisoryJobs` are the run's jobs of the sets
 * that do not block; `history` is the ledger of finished main runs.
 */
export function advisoryReport(advisoryJobs: LedgerJob[], history: Ledger) {
	const failures: AdvisoryFailure[] = [];
	const seen = new Set<string>();
	for (const job of advisoryJobs) {
		const platform = platformOf(job.name);
		for (const r of job.results) {
			if (r.status !== "fail") continue;
			const key = `${platform}|${r.journey}`;
			if (seen.has(key)) continue;
			seen.add(key);
			const h = history.journeys.find(
				(x) => x.platform === platform && x.name === r.journey,
			);
			failures.push({
				journey: r.journey,
				platform,
				set: setOf(job.name),
				assertion: r.assertion,
				ledger: h
					? `failed ${h.failures} of ${h.runsSeen} finished main runs (${h.passRate.toFixed(1)}% pass), last failure run ${h.lastFailureRun ?? "none"}`
					: "no ledger history for this journey",
			});
		}
	}
	const shardFailed = advisoryJobs.filter(
		(j) =>
			j.conclusion === "failure" && !j.results.some((r) => r.status === "fail"),
	);
	const lines = failures.map(
		(f) =>
			`ADVISORY: not blocking: ${f.journey} (${f.platform}, ${f.set}) failed: ${f.assertion}\n  ledger: ${f.ledger}`,
	);
	for (const j of shardFailed)
		lines.push(
			`ADVISORY: not blocking: ${j.name} failed with no journey failure in its log (timeout or runner)`,
		);
	const text = lines.length
		? lines.join("\n")
		: "Advisory set: every advisory journey that ran passed.";
	const markdown = [
		"### E2E advisory (never blocks)",
		"",
		...(lines.length
			? [
					"| journey | platform | assertion | ledger |",
					"|---|---|---|---|",
					...failures.map(
						(f) =>
							`| ${md(f.journey)} | ${f.platform} | ${md(f.assertion)} | ${md(f.ledger)} |`,
					),
					...shardFailed.map(
						(j) =>
							`| ${md(j.name)} | ${platformOf(j.name)} | shard failed, no journey failure in its log | - |`,
					),
					"",
					"ADVISORY: not blocking. A failure here is never retried to turn green; it stays in this summary and in `pnpm ci:ledger`.",
				]
			: ["Every advisory journey that ran passed."]),
		"",
	].join("\n");
	return { failures, shardFailed, text, markdown };
}
