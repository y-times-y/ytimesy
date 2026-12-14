import { describe, expect, it } from "vitest";
import {
	failedJourneys,
	releasedDesktopTag,
	skewJourneys,
} from "../scripts/version-skew";

describe("the released desktop app a website deploy is checked against", () => {
	it("is the newest published desktop release, prereleases (betas) included", () => {
		expect(
			releasedDesktopTag([
				{
					tagName: "desktop-v0.2.0-beta.7",
					isDraft: true,
					publishedAt: "2026-12-14T10:00:00Z",
				},
				{
					tagName: "desktop-v0.2.0-beta.6",
					isDraft: false,
					publishedAt: "2026-12-12T07:21:13Z",
				},
				{
					tagName: "deploy-2026-12-13-09cf1af842a5",
					isDraft: false,
					publishedAt: "2026-12-13T09:00:00Z",
				},
				{
					tagName: "desktop-v0.2.0-beta.5",
					isDraft: false,
					publishedAt: "2026-12-08T07:00:00Z",
				},
			]),
		).toBe("desktop-v0.2.0-beta.6");
	});
	it("is none when no desktop release was ever published", () => {
		expect(
			releasedDesktopTag([
				{ tagName: "desktop-v0.1.0", isDraft: true, publishedAt: "" },
				{ tagName: "cli-v1.0.0", isDraft: false, publishedAt: "2026-01-01" },
			]),
		).toBeNull();
	});
});

describe("the journeys the skew check runs", () => {
	const all = [
		"packages/desktop/e2e/journeys/super-agent.e2e.ts",
		"packages/desktop/e2e/journeys/queue-and-stop-here.e2e.ts",
		"packages/desktop/e2e/journeys/brand-new.e2e.ts",
	];
	it("are the journeys the released app already passed: present at its tag and unchanged since", () => {
		expect(
			skewJourneys(all, {
				atTag: new Set([
					"packages/desktop/e2e/journeys/super-agent.e2e.ts",
					"packages/desktop/e2e/journeys/queue-and-stop-here.e2e.ts",
				]),
				changedSinceTag: new Set([
					"packages/desktop/e2e/journeys/queue-and-stop-here.e2e.ts",
				]),
			}),
		).toEqual(["packages/desktop/e2e/journeys/super-agent.e2e.ts"]);
	});
	it("never runs an empty list silently: no journey left is an error", () => {
		expect(() =>
			skewJourneys(all, { atTag: new Set(), changedSinceTag: new Set() }),
		).toThrow(/no journey/i);
	});
});

describe("what a failed skew check reports", () => {
	it("names each failed journey with its file", () => {
		const report = {
			testResults: [
				{
					name: "/w/packages/desktop/e2e/journeys/super-agent.e2e.ts",
					assertionResults: [
						{ fullName: "the Super agent answers", status: "failed" },
						{ fullName: "the Super agent opens", status: "passed" },
					],
				},
				{
					name: "/w/packages/desktop/e2e/journeys/queue.e2e.ts",
					assertionResults: [{ fullName: "a queue drains", status: "passed" }],
				},
			],
		};
		expect(failedJourneys(report)).toEqual([
			"super-agent.e2e.ts: the Super agent answers",
		]);
	});
	it("treats a file that failed before any journey ran as failed", () => {
		expect(
			failedJourneys({
				testResults: [
					{
						name: "/w/packages/desktop/e2e/journeys/x.e2e.ts",
						status: "failed",
						message: "global setup failed",
						assertionResults: [],
					},
				],
			}),
		).toEqual(["x.e2e.ts: global setup failed"]);
	});
});
