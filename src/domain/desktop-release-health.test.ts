import { describe, expect, it } from "vitest";
import {
	compareDesktopVersions,
	type DesktopReleaseRow,
	desktopReleaseGate,
	desktopReleaseTable,
	feedVersion,
	normalizeDesktopVersion,
	RELEASE_GATE_DEFAULTS,
} from "./desktop-release-health";

const row = (
	version: string,
	activeUsers: number,
	kinds: Record<string, number>,
): DesktopReleaseRow => ({
	version,
	activeUsers,
	errors: Object.values(kinds).reduce((sum, n) => sum + n, 0),
	kinds,
});

describe("desktop versions", () => {
	it("one spelling, with or without the app's prefix", () => {
		expect(normalizeDesktopVersion("desktop-0.2.0")).toBe("0.2.0");
		expect(normalizeDesktopVersion("0.2.0-beta.3")).toBe("0.2.0-beta.3");
	});
	it("ordered as releases are: a pre-release before its release", () => {
		const sorted = ["0.2.0", "0.10.0", "0.2.0-beta.10", "0.2.0-beta.3", "0.1.9"]
			.sort(compareDesktopVersions)
			.reverse();
		expect(sorted).toEqual([
			"0.10.0",
			"0.2.0",
			"0.2.0-beta.10",
			"0.2.0-beta.3",
			"0.1.9",
		]);
	});
});

describe("the per-release table", () => {
	it("errors per active user, by version and kind, newest first", () => {
		const table = desktopReleaseTable([
			row("0.3.0", 4, { "tool-failed": 6, "main-error": 2 }),
			row("0.2.0", 0, { "page-error": 1 }),
		]);
		expect(table).toBe(
			[
				"| Version | Active users | Errors | Errors per user | By kind |",
				"| --- | ---: | ---: | ---: | --- |",
				"| 0.3.0 | 4 | 8 | 2.00 | tool-failed 6, main-error 2 |",
				"| 0.2.0 | 0 | 1 | n/a | page-error 1 |",
			].join("\n"),
		);
		expect(desktopReleaseTable([])).toBe("No desktop release reported.");
	});
});

describe("the release gate", () => {
	const gate = (
		rows: DesktopReleaseRow[],
		previous = "0.2.0",
		override = false,
	) => desktopReleaseGate({ candidate: "0.3.0", previous, rows, override });

	it("passes a release no worse than the one before it", () => {
		const decision = gate([
			row("0.3.0", 40, { "tool-failed": 20 }),
			row("0.2.0", 100, { "tool-failed": 60 }),
		]);
		expect(decision.verdict).toBe("pass");
		expect(decision.exitCode).toBe(0);
	});

	it("refuses one clearly worse: errors per user at least 1.5 times and 0.5 more per user", () => {
		const decision = gate([
			row("0.3.0", 40, { "tool-failed": 60, "main-error": 4 }),
			row("0.2.0", 100, { "tool-failed": 50 }),
		]);
		expect(decision.verdict).toBe("refuse");
		expect(decision.exitCode).toBe(1);
		expect(decision.lines.join("\n")).toContain("1.60 errors per user");
		expect(decision.lines.join("\n")).toContain("0.50 for 0.2.0");
	});

	it("worse by ratio but by little per user is not clearly worse (0.02 to 0.05)", () => {
		expect(
			gate([
				row("0.3.0", 100, { "page-error": 5 }),
				row("0.2.0", 100, { "page-error": 2 }),
			]).verdict,
		).toBe("pass");
	});

	it("a single kind that got clearly worse refuses too, even when the total did not", () => {
		const decision = gate([
			row("0.3.0", 50, { "worker-error": 40, "page-error": 10 }),
			row("0.2.0", 50, { "worker-error": 2, "page-error": 80 }),
		]);
		expect(decision.verdict).toBe("refuse");
		expect(decision.lines.join("\n")).toContain("worker-error");
	});

	it("too few users on either version: inconclusive, which does not block but says so", () => {
		const few = gate([
			row("0.3.0", RELEASE_GATE_DEFAULTS.minUsers - 1, { "main-error": 90 }),
			row("0.2.0", 100, {}),
		]);
		expect(few.verdict).toBe("inconclusive");
		expect(few.exitCode).toBe(0);
		expect(few.lines.join("\n")).toMatch(/not enough users/i);
		expect(gate([row("0.2.0", 100, {})]).verdict).toBe("inconclusive");
	});

	it("the override promotes a refused release, and says it was overridden", () => {
		const decision = gate(
			[
				row("0.3.0", 40, { "tool-failed": 60 }),
				row("0.2.0", 100, { "tool-failed": 50 }),
			],
			"0.2.0",
			true,
		);
		expect(decision.verdict).toBe("refuse");
		expect(decision.exitCode).toBe(0);
		expect(decision.lines.join("\n")).toMatch(/overridden/i);
	});

	it("promoting the version already served, or rolling back: nothing to compare", () => {
		expect(gate([row("0.3.0", 50, {})], "0.3.0").verdict).toBe("pass");
		expect(
			desktopReleaseGate({
				candidate: "0.2.0",
				previous: "0.3.0",
				rows: [row("0.3.0", 50, { "main-error": 500 })],
				override: false,
			}).verdict,
		).toBe("pass");
	});
});

describe("the version a channel serves", () => {
	it("is the version line of its update file", () => {
		expect(
			feedVersion(
				"version: 0.2.0-beta.3\nfiles:\n  - url: ytimesy-0.2.0-beta.3-mac.zip\n    sha512: abc\npath: x\n",
			),
		).toBe("0.2.0-beta.3");
		expect(feedVersion("version: '0.3.0'\n")).toBe("0.3.0");
		expect(feedVersion("files: []\n")).toBeNull();
		expect(feedVersion("version: ../../etc\n")).toBeNull();
	});
});
