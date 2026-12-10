import { describe, expect, it } from "vitest";
import { acceptedBy, rolloutWaves } from "../scripts/origin-rollout";

const RELEASE = "b".repeat(32);

describe("the order servers take a release in", () => {
	it("adds one server per wave, in a fixed order, and ends with everyone", () => {
		expect(rolloutWaves(["i-b", "i-a", "i-c"])).toEqual([
			"i-a",
			"i-a,i-b",
			"i-a,i-b,i-c",
			"*",
		]);
	});

	it("is a single wave for one server, and nothing to roll for none", () => {
		expect(rolloutWaves(["i-a"])).toEqual(["i-a", "*"]);
		expect(rolloutWaves([])).toEqual(["*"]);
	});
});

describe("which servers reported the release healthy or failed", () => {
	const lines = [
		`2026-12-10T08:36:34+00:00 ytimesy-origin-update: restarting on ${RELEASE} [i-a]`,
		`ytimesy-origin-update: release ${RELEASE} is healthy [i-a]`,
		`ytimesy-origin-update: release ${RELEASE} failed its health check [i-b]`,
		`ytimesy-origin-update: release ${"c".repeat(32)} is healthy [i-c]`,
		`ytimesy-origin-update: release ${RELEASE} is healthy`,
	];

	it("reads the instance id each line ends with, for this release only", () => {
		const result = acceptedBy(lines, RELEASE);
		expect([...result.healthy]).toEqual(["i-a"]);
		expect([...result.failed]).toEqual(["i-b"]);
	});

	it("ignores a line that names no instance (a server on the old script)", () => {
		expect(acceptedBy([lines[4] as string], RELEASE).healthy.size).toBe(0);
	});
});
