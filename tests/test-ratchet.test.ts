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
});
