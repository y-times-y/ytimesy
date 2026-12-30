import { describe, expect, it } from "vitest";
import { ratchet } from "../scripts/test-ratchet";

const report = (failed: string[], passed: string[] = []) => ({
	testResults: [
		...failed.map((name) => ({ name: `/repo/${name}`, status: "failed" })),
		...passed.map((name) => ({ name: `/repo/${name}`, status: "passed" })),
	],
});

describe("test ratchet", () => {
	it("passes when only files in the baseline fail", () => {
		const result = ratchet(
			report(["a.test.ts"], ["b.test.ts"]),
			["a.test.ts"],
			"/repo/",
		);
		expect(result.newFailures).toEqual([]);
		expect(result.fixed).toEqual([]);
	});

	it("fails on a file that fails and is not in the baseline", () => {
		const result = ratchet(
			report(["a.test.ts", "c.test.ts"]),
			["a.test.ts"],
			"/repo/",
		);
		expect(result.newFailures).toEqual(["c.test.ts"]);
	});

	it("lists baseline files that pass now so the baseline shrinks", () => {
		const result = ratchet(report([], ["a.test.ts"]), ["a.test.ts"], "/repo/");
		expect(result.fixed).toEqual(["a.test.ts"]);
		expect(result.newFailures).toEqual([]);
	});

	it("catches another test breaking in a file that already has a known failure", () => {
		const file = (statuses: Record<string, string>) => ({
			testResults: [
				{
					name: "/repo/a.test.ts",
					status: "failed",
					assertionResults: Object.entries(statuses).map(
						([fullName, status]) => ({ fullName, status }),
					),
				},
			],
		});
		const baseline = ["a.test.ts > old failure"];
		expect(
			ratchet(
				file({ "old\nfailure": "failed", b: "passed" }),
				baseline,
				"/repo/",
			).newFailures,
		).toEqual([]);
		const broke = ratchet(
			file({ "old\nfailure": "failed", b: "failed" }),
			baseline,
			"/repo/",
		);
		expect(broke.newFailures).toEqual(["a.test.ts > b"]);
		expect(broke.newFailureFiles).toEqual(["a.test.ts"]);
		expect(
			ratchet(
				file({ "old\nfailure": "passed", b: "failed" }),
				baseline,
				"/repo/",
			).fixed,
		).toEqual(baseline);
	});
});

describe("the reason of a new failure", () => {
	it("is its first line, without colours, beside the test's name", () => {
		const result = ratchet(
			{
				testResults: [
					{
						name: "/repo/a.test.ts",
						status: "failed",
						assertionResults: [
							{
								fullName: "waits",
								status: "failed",
								failureMessages: [
									"\u001b[31mError: Hook timed out in 10000ms.\u001b[39m\n    at beforeEach",
								],
							},
						],
					},
				],
			},
			[],
			"/repo/",
		);
		expect(result.newFailures).toEqual(["a.test.ts > waits"]);
		expect(result.reasons).toEqual({
			"a.test.ts > waits": "Error: Hook timed out in 10000ms.",
		});
	});
});
