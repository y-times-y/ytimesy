import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { acceptedBy, swapSteps } from "../scripts/origin-rollout";

const RELEASE = "b".repeat(32);

describe("the steps of a blue/green switch", () => {
	it("takes each server out in turn, lets the tunnel settle, and ends with everyone", () => {
		expect(swapSteps(["i-b", "i-a"])).toEqual([
			{ rollout: "i-a=out,i-b=serve", waitFor: "i-a" },
			{ rollout: "i-a=serve,i-b=serve", settleSeconds: 10 },
			{ rollout: "i-a=serve,i-b=out", waitFor: "i-b" },
			{ rollout: "*" },
		]);
	});

	it("is one step for a single server, and nothing for none", () => {
		expect(swapSteps(["i-a"])).toEqual([
			{ rollout: "i-a=out", waitFor: "i-a" },
			{ rollout: "*" },
		]);
		expect(swapSteps([])).toEqual([{ rollout: "*" }]);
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

describe("every way to release switches one server at a time, with its files in place first", () => {
	it("the full production deploy rolls too (2026-12-22: it moved both servers at once, each on its own minute timer)", () => {
		const script = readFileSync("scripts/deploy-production.ts", "utf8");
		const onOrigin = script.slice(
			script.indexOf("const originProblems"),
			script.indexOf("const smokeProblems"),
		);
		expect(onOrigin).toContain('publishOrigin(["--rolling"])');
	});

	it("uploads the release's client files before any server is told about the release", () => {
		const script = readFileSync("scripts/publish-origin.ts", "utf8");
		const upload = script.indexOf("uploadClientFiles(release.");
		expect(upload).toBeGreaterThan(-1);
		expect(upload).toBeLessThan(
			script.indexOf(
				"putParameter(folder, ORIGIN_PARAMETERS.release, release.key",
			),
		);
	});
});
