import { describe, expect, it } from "vitest";
import {
	type TrafficSnapshot,
	trafficAlertKey,
	trafficAlerts,
} from "./traffic-alerts";

const quiet: TrafficSnapshot = {
	turns: 20,
	finished: 20,
	failed: 0,
	p90QueueWaitSeconds: 0,
	stuck: 0,
	families: [{ family: "gpt", finished: 20, failed: 0 }],
};
const kinds = (snapshot: Partial<TrafficSnapshot>) =>
	trafficAlerts({ ...quiet, ...snapshot }).map((alert) => alert.kind);

describe("trafficAlerts", () => {
	it("is silent for healthy traffic", () => {
		expect(kinds({})).toEqual([]);
	});

	it.each([
		["25% of 20 finished", 20, 5, false],
		["30% of 10 finished", 10, 3, true],
		["exactly 30% of 8 rounds below, 3 of 8 is 37%", 8, 3, true],
		["100% of 7 (quiet hours)", 7, 7, false],
		["no turns", 0, 0, false],
	])("overall failure rate: %s", (_name, finished, failed, alerts) => {
		const result = kinds({ finished, failed, turns: finished, families: [] });
		expect(result.includes("traffic-failure-rate")).toBe(alerts);
	});

	it.each([
		["50% of 6", 6, 3, true],
		["40% of 10", 10, 4, false],
		["all of 4 (too few)", 4, 4, false],
	])("one provider: %s", (_name, finished, failed, alerts) => {
		const result = trafficAlerts({
			...quiet,
			families: [
				{ family: "gpt", finished: 20, failed: 0 },
				{ family: "claude", finished, failed },
			],
		}).filter((alert) => alert.kind === "traffic-provider-failure");
		expect(result.length).toBe(alerts ? 1 : 0);
		if (alerts) expect(result[0].text).toContain("claude");
	});

	it("names every failing provider in a single alert", () => {
		const result = trafficAlerts({
			...quiet,
			families: [
				{ family: "claude", finished: 6, failed: 6 },
				{ family: "gemini", finished: 5, failed: 5 },
			],
		}).filter((alert) => alert.kind === "traffic-provider-failure");
		expect(result).toHaveLength(1);
		expect(result[0].text).toContain("claude");
		expect(result[0].text).toContain("gemini");
	});

	it.each([
		["p90 59 s", 59, 20, false],
		["p90 60 s", 60, 8, true],
		["p90 600 s but 7 turns", 600, 7, false],
	])("queue wait: %s", (_name, p90QueueWaitSeconds, turns, alerts) => {
		expect(
			kinds({ p90QueueWaitSeconds, turns }).includes("traffic-queue-wait"),
		).toBe(alerts);
	});

	it("alerts on any stuck turn, even in quiet hours", () => {
		expect(kinds({ stuck: 1, turns: 1, finished: 0 })).toEqual([
			"traffic-stuck",
		]);
		expect(kinds({ stuck: 0 })).toEqual([]);
	});

	it("carries counts and percentages only", () => {
		const [alert] = trafficAlerts({
			...quiet,
			finished: 10,
			failed: 5,
			turns: 10,
			families: [],
		});
		expect(alert.text).toContain("5 of 10");
		expect(alert.text).toContain("50%");
		expect(alert.text).toContain("15 minutes");
	});
});

describe("trafficAlertKey", () => {
	it("is one key per 6 UTC hours", () => {
		const key = (iso: string) => trafficAlertKey(new Date(iso));
		expect(key("2026-12-04T00:00:00Z")).toBe(key("2026-12-04T05:59:00Z"));
		expect(key("2026-12-04T05:59:00Z")).not.toBe(key("2026-12-04T06:00:00Z"));
		expect(key("2026-12-04T23:00:00Z")).not.toBe(key("2026-12-05T00:00:00Z"));
	});
});
