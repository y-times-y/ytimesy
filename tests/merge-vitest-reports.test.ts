import { expect, it } from "vitest";
import { mergeReports } from "../scripts/merge-vitest-reports";
import { ratchet } from "../scripts/test-ratchet";

it("joins every shard's files, so the ratchet sees the whole suite", () => {
	const merged = mergeReports([
		{ testResults: [{ name: "/r/a.test.ts", status: "passed" }] },
		{ testResults: [{ name: "/r/b.test.ts", status: "failed" }] },
		{ testResults: [] },
	]);
	expect(merged.testResults.map((result) => result.name)).toEqual([
		"/r/a.test.ts",
		"/r/b.test.ts",
	]);
	expect(ratchet(merged, [], "/r/").newFailures).toEqual(["b.test.ts"]);
	expect(ratchet(merged, ["b.test.ts"], "/r/").newFailures).toEqual([]);
});
