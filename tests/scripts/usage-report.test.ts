import { describe, expect, it } from "vitest";
import {
	buildQuery,
	type DayUsage,
	dailyBudget,
	dayRange,
	dayTotals,
	formatDays,
	type GraphqlResponse,
	overBudgetRatio,
	parseNamespaces,
	parseUsage,
	projectMonth,
	verdict,
} from "../../scripts/usage-report-lib";

const classes = parseNamespaces({
	result: [
		{ id: "ns-chat", class: "ModelConversation" },
		{ id: "ns-hub", class: "UserHub" },
	],
});

const fixture: GraphqlResponse = {
	data: {
		viewer: {
			accounts: [
				{
					duration: [
						{
							dimensions: { date: "2026-11-29", namespaceId: "ns-chat" },
							sum: { duration: 15_000 },
						},
						{
							dimensions: { date: "2026-11-29", namespaceId: "ns-hub" },
							sum: { duration: 500 },
						},
						{
							dimensions: { date: "2026-11-30", namespaceId: "ns-chat" },
							sum: { duration: 12_500 },
						},
					],
					doRequests: [
						{
							dimensions: { date: "2026-11-29", namespaceId: "ns-chat" },
							sum: { requests: 30_000 },
						},
						{
							dimensions: { date: "2026-11-30", namespaceId: "ns-gone" },
							sum: { requests: 21_000 },
						},
					],
					workers: [
						{
							dimensions: { date: "2026-11-29", scriptName: "ytimesy-edge" },
							sum: { requests: 82_000, cpuTimeUs: 2_000_000_000 },
						},
						{
							dimensions: { date: "2026-11-29", scriptName: "other-site" },
							sum: { requests: 999, cpuTimeUs: 1 },
						},
					],
				},
			],
		},
	},
};

describe("buildQuery", () => {
	it("names the three datasets and the date filters", () => {
		const { query, variables } = buildQuery("acc", "2026-11-24", "2026-11-30");
		expect(query).toContain("durableObjectsPeriodicGroups");
		expect(query).toContain("durableObjectsInvocationsAdaptiveGroups");
		expect(query).toContain("workersInvocationsAdaptive");
		expect(variables).toEqual({
			accountTag: "acc",
			from: "2026-11-24",
			to: "2026-11-30",
			fromTime: "2026-11-24T00:00:00Z",
			toTime: "2026-11-30T23:59:59Z",
		});
	});
	it("covers N UTC days ending today", () => {
		expect(dayRange(new Date("2026-11-30T05:00:00Z"), 7)).toEqual({
			from: "2026-11-24",
			to: "2026-11-30",
		});
	});
});

describe("parseUsage", () => {
	const days = parseUsage(fixture, classes);
	it("groups by day and class name, with unknown namespaces labelled", () => {
		expect(days.map((d) => d.date)).toEqual(["2026-11-29", "2026-11-30"]);
		expect(days[0]?.doGbSecondsByClass).toEqual({
			ModelConversation: 15_000,
			UserHub: 500,
		});
		expect(days[1]?.doRequestsByClass).toEqual({ "unknown-ns-gone": 21_000 });
	});
	it("keeps only ytimesy scripts and converts CPU to seconds", () => {
		expect(days[0]?.workerRequestsByScript).toEqual({ "ytimesy-edge": 82_000 });
		expect(days[0]?.cpuSecondsByScript).toEqual({ "ytimesy-edge": 2_000 });
	});
	it("throws on GraphQL errors", () => {
		expect(() =>
			parseUsage({ errors: [{ message: "denied" }] }, classes),
		).toThrow(/denied/);
	});
});

describe("budget maths", () => {
	it("scales daily budgets with users", () => {
		const b = dailyBudget(100);
		expect(b.doGbSeconds).toBeCloseTo(400_000 / 30);
		expect(b.cpuSeconds).toBeCloseTo(1_000);
		expect(dailyBudget(10).doRequests).toBeCloseTo(100_000 / 30);
	});
	it("gives verdicts", () => {
		expect(verdict(overBudgetRatio(5, 10))).toBe("within budget");
		expect(verdict(0.9)).toBe("close to budget");
		expect(verdict(overBudgetRatio(2_000, 1_000))).toBe("2.0x over budget");
		expect(verdict(overBudgetRatio(1, 0))).toBe("no budget");
	});
	it("prints the ratio and a verdict per resource", () => {
		const text = formatDays(parseUsage(fixture, classes), 100);
		expect(text).toContain("2026-11-29");
		expect(text).toContain("x over budget");
		expect(text).toContain("Worker CPU (s): 2.0x over budget");
		expect(
			dayTotals(parseUsage(fixture, classes)[0] as DayUsage).doGbSeconds,
		).toBe(15_500);
	});
});

describe("projectMonth", () => {
	const day = (date: string, gb: number): GraphqlResponse["data"] => ({
		viewer: {
			accounts: [
				{
					duration: [
						{
							dimensions: { date, namespaceId: "ns-chat" },
							sum: { duration: gb },
						},
					],
				},
			],
		},
	});
	const merged = (values: [string, number][]) =>
		values.flatMap(([d, g]) => parseUsage({ data: day(d, g) }, classes));

	it("projects the month and the day the allowance is crossed", () => {
		// 30,000 GB-s a day for 10 days: 300k so far, 900k projected over 400k.
		const days = merged(
			Array.from({ length: 10 }, (_, i) => [
				`2026-11-${String(i + 1).padStart(2, "0")}`,
				30_000,
			]),
		);
		const gb = projectMonth(days, "2026-11-01")[0];
		expect(gb?.monthToDate).toBe(300_000);
		expect(gb?.projected).toBe(900_000);
		expect(gb?.exceededOn).toBe("2026-11-14"); // ceil(400000/30000) = 14
	});
	it("reports the actual day when already exceeded", () => {
		const days = merged([
			["2026-11-01", 250_000],
			["2026-11-02", 250_000],
		]);
		expect(projectMonth(days, "2026-11-01")[0]?.exceededOn).toBe("2026-11-02");
	});
	it("reports none when within the allowance", () => {
		const days = merged([["2026-11-01", 1_000]]);
		expect(projectMonth(days, "2026-11-01")[0]?.exceededOn).toBeNull();
	});
});
