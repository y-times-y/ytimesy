import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	advisoryReport,
	buildLedger,
	type LedgerRun,
	parseJobLog,
	platformOf,
	renderMarkdown,
} from "../scripts/ci-ledger-lib";

const fixture = (n: string) =>
	readFileSync(`tests/fixtures/ci-ledger/${n}`, "utf8");

describe("parseJobLog", () => {
	it("reads a failed macOS shard: the failing test with its assertion, passes counted, build noise ignored", () => {
		const r = parseJobLog(fixture("mac-failed-shard.log"));
		const failed = r.filter((x) => x.status === "fail");
		expect(failed).toHaveLength(1);
		expect(failed[0].journey).toBe("web-parity");
		expect(failed[0].assertion).toMatch(
			/^Something went wrong in the app \(shared invariants\)/,
		);
		expect(r.filter((x) => x.status === "pass").length).toBeGreaterThanOrEqual(
			7,
		);
		expect(r.every((x) => x.journey === "web-parity")).toBe(true);
	});
	it("reads a passing Linux shard: skipped tests are left out, test names lose their duration", () => {
		const r = parseJobLog(fixture("linux-passed-shard.log"));
		expect(r.every((x) => x.status === "pass")).toBe(true);
		expect(new Set(r.map((x) => x.journey))).toEqual(
			new Set([
				"control-matrix",
				"browser-only-when-needed",
				"mods-pages",
				"place-toggle-imported",
			]),
		);
		expect(r.some((x) => x.test.startsWith("@mac"))).toBe(false);
		expect(r.some((x) => /\d+ms$/.test(x.test))).toBe(false);
	});
	it("takes a timeout's assertion from the FAIL block when the reporter prints no arrow line", () => {
		const log = [
			" × packages/desktop/e2e/journeys/mods-parts.e2e.ts > a part 30001ms",
			"FAIL  packages/desktop/e2e/journeys/mods-parts.e2e.ts > a part",
			"Error: Test timed out in 30000ms.",
		].join("\n");
		const [r] = parseJobLog(log);
		expect(r.assertion).toBe("Error: Test timed out in 30000ms.");
	});
	it("strips timestamps and colour codes", () => {
		const e = String.fromCharCode(27);
		const log = `2026-12-21T16:54:15.5893990Z ${e}[31m × packages/desktop/e2e/journeys/a.e2e.ts > t 5ms${e}[39m\n2026-12-21T16:54:15.5926790Z    → boom`;
		expect(parseJobLog(log)).toEqual([
			{ journey: "a", test: "t", status: "fail", assertion: "boom" },
		]);
	});
});

const job = (
	name: string,
	conclusion: "success" | "failure",
	results: [string, "pass" | "fail", string?][],
) => ({
	jobId: 1,
	name,
	conclusion,
	results: results.map(([journey, status, assertion]) => ({
		journey,
		test: "t",
		status,
		assertion: assertion ?? "",
	})),
});
const runs: LedgerRun[] = [
	{
		runId: 3,
		sha: "c",
		createdAt: "2026-12-21T00:00:00Z",
		jobs: [
			job("journeys (1)", "failure", [
				["a", "fail", "boom"],
				["b", "pass"],
			]),
			job("linux / journeys (1)", "success", [
				["a", "pass"],
				["b", "pass"],
			]),
		],
	},
	{
		runId: 2,
		sha: "b",
		createdAt: "2026-12-20T00:00:00Z",
		jobs: [
			job("journeys (1)", "success", [
				["a", "pass"],
				["b", "pass"],
			]),
			job("linux / journeys (1)", "success", [
				["a", "pass"],
				["b", "pass"],
			]),
		],
	},
	{
		runId: 1,
		sha: "a",
		createdAt: "2026-12-19T00:00:00Z",
		jobs: [
			job("journeys (1)", "failure", []),
			job("linux / journeys (1)", "success", [["a", "pass"]]),
		],
	},
];

describe("buildLedger", () => {
	const l = buildLedger(runs);
	const find = (rows: typeof l.journeys, name: string, p: string) =>
		rows.find((r) => r.name === name && r.platform === p);
	it("counts runs seen, failures and pass rate per journey and platform", () => {
		expect(find(l.journeys, "a", "mac")).toMatchObject({
			runsSeen: 3 - 1,
			failures: 1,
			passRate: 50,
			lastFailureRun: 3,
			assertion: "boom",
		});
		expect(find(l.journeys, "a", "linux")).toMatchObject({
			runsSeen: 3,
			failures: 0,
			passRate: 100,
			lastFailureRun: null,
		});
		expect(find(l.journeys, "b", "mac")).toMatchObject({
			runsSeen: 2,
			failures: 0,
		});
	});
	it("counts a shard failed when its job failed, even with no journey failure in the log", () => {
		expect(find(l.shards, "mac shard 1", "mac")).toMatchObject({
			runsSeen: 3,
			failures: 2,
			failedRuns: [3, 1],
		});
		expect(find(l.shards, "mac shard 1", "mac")?.assertion).toBe("a: boom");
		const timeout = buildLedger([runs[2]]).shards.find(
			(s) => s.platform === "mac",
		);
		expect(timeout?.assertion).toMatch(/no journey failure/);
		expect(find(l.shards, "linux shard 1", "linux")?.failures).toBe(0);
	});
	it("sorts the worst pass rate first, and tells Linux from macOS by job name", () => {
		expect(l.journeys[0]).toMatchObject({ name: "a", platform: "mac" });
		expect(platformOf("linux / journeys (3)")).toBe("linux");
		expect(platformOf("linux-advisory / journeys (3)")).toBe("linux");
		expect(platformOf("journeys (3)")).toBe("mac");
	});
	it("renders Markdown with only the journeys that failed, and escapes table pipes", () => {
		const md = renderMarkdown(
			buildLedger([
				{
					...runs[0],
					jobs: [
						job("journeys (1)", "failure", [
							["a", "fail", "x | y"],
							["b", "pass"],
						]),
					],
				},
			]),
		);
		expect(md).toContain("| a | mac | 1 | 1 | 0.0 | 3 | x \\| y |");
		expect(md.split("#### Shards")[0]).not.toContain("| b |");
	});
});

describe("advisoryReport", () => {
	const history = buildLedger(runs);
	it("names each failed advisory journey with its ledger line and says it does not block", () => {
		const r = advisoryReport(
			[
				job("journeys (1)", "failure", [
					["a", "fail", "boom"],
					["b", "pass"],
				]),
				job("linux-advisory / journeys (2)", "success", [["a", "pass"]]),
			],
			history,
		);
		expect(r.failures).toHaveLength(1);
		expect(r.text).toContain(
			"ADVISORY: not blocking: a (mac, mac) failed: boom",
		);
		expect(r.text).toContain(
			"ledger: failed 1 of 2 finished main runs (50.0% pass), last failure run 3",
		);
		expect(r.markdown).toContain("never retried");
	});
	it("says so when every advisory journey passed, and flags a shard that failed without a journey failure", () => {
		expect(
			advisoryReport(
				[job("linux-advisory / journeys (1)", "success", [["a", "pass"]])],
				history,
			).text,
		).toMatch(/passed/);
		const t = advisoryReport([job("journeys (3)", "failure", [])], history);
		expect(t.text).toContain(
			"journeys (3) failed with no journey failure in its log",
		);
	});
});
