import { describe, expect, it } from "vitest";
import {
	changelogHasVersion,
	ciVerdict,
	isNewerVersion,
	journeysProblem,
	testedTreeVerdict,
	versionFromTag,
	versionProblems,
} from "../scripts/release-preflight";

describe("release preflight (scripts/release-preflight.ts)", () => {
	it("stops on journeys that failed, never waits for ones still running", () => {
		const run = (status: string, conclusion: string | null) => [
			{ name: "linux-journeys", status, conclusion },
			// A hosted Mac that never started: not about the code.
			{ name: "e2e", status: "completed", conclusion: "failure" },
		];
		expect(journeysProblem(run("completed", "failure"))).toMatch(/journeys/);
		expect(journeysProblem(run("completed", "success"))).toBeNull();
		expect(journeysProblem(run("in_progress", null))).toBeNull();
		// Stopped before they answered: like running, no failure.
		expect(journeysProblem(run("completed", "cancelled"))).toBeNull();
		expect(journeysProblem(run("completed", "skipped"))).toBeNull();
		expect(journeysProblem([])).toBeNull();
	});

	it("passes only when the CI check finished green on the commit", () => {
		const run = (status: string, conclusion: string | null) => ({
			name: "check",
			status,
			conclusion,
		});
		expect(ciVerdict([run("completed", "success")], "check")).toEqual({
			state: "passed",
		});
		expect(ciVerdict([run("in_progress", null)], "check").state).toBe(
			"running",
		);
		expect(ciVerdict([run("queued", null)], "check").state).toBe("running");
		expect(ciVerdict([run("completed", "failure")], "check").state).toBe(
			"failed",
		);
		expect(ciVerdict([run("completed", "cancelled")], "check").state).toBe(
			"failed",
		);
		// Another workflow's green check is not this one.
		expect(
			ciVerdict(
				[{ name: "build", status: "completed", conclusion: "success" }],
				"check",
			).state,
		).toBe("missing");
		expect(ciVerdict([], "check").state).toBe("missing");
	});

	it("a pull request's result counts for main when it tested the same files", () => {
		const check = (conclusion: string) => [
			{ name: "check", status: "completed", conclusion },
		];
		const e2e = (status: string, conclusion: string | null) => [
			{ status, conclusion },
		];
		const artifact = { fork: false, expired: false };
		const verdict = (over: Partial<Parameters<typeof testedTreeVerdict>[0]>) =>
			testedTreeVerdict({
				artifact,
				checks: check("success"),
				journeys: e2e("completed", "success"),
				...over,
			}).state;
		expect(verdict({})).toBe("passed");
		// The change touches nothing the journeys cover.
		expect(verdict({ journeys: [] })).toBe("passed");
		expect(verdict({ artifact: null })).toBe("missing");
		expect(verdict({ artifact: { fork: true, expired: false } })).toBe(
			"missing",
		);
		expect(verdict({ checks: check("failure") })).toBe("missing");
		expect(verdict({ journeys: e2e("in_progress", null) })).toBe("running");
		expect(verdict({ journeys: e2e("completed", "failure") })).toBe("failed");
		// Cancelled says nothing about the code: main's own run decides.
		expect(verdict({ journeys: e2e("completed", "cancelled") })).toBe(
			"missing",
		);
	});

	it("takes the newest run when a check ran more than once", () => {
		expect(
			ciVerdict(
				[
					{
						name: "check",
						status: "completed",
						conclusion: "failure",
						started_at: "2026-12-11T10:00:00Z",
					},
					{
						name: "check",
						status: "completed",
						conclusion: "success",
						started_at: "2026-12-11T11:00:00Z",
					},
				],
				"check",
			).state,
		).toBe("passed");
	});

	it("reads a version from a release tag and refuses anything else", () => {
		expect(versionFromTag("cli-v0.1.3", "cli-v")).toBe("0.1.3");
		expect(versionFromTag("desktop-v0.2.0-beta.5", "desktop-v")).toBe(
			"0.2.0-beta.5",
		);
		expect(versionFromTag("refs/tags/cli-v0.1.3", "cli-v")).toBe("0.1.3");
		expect(versionFromTag("cli-v1.2", "cli-v")).toBeNull();
		expect(versionFromTag("desktop-v0.2.0", "cli-v")).toBeNull();
		expect(versionFromTag("cli-vlatest", "cli-v")).toBeNull();
	});

	it("orders versions, with a pre-release before its release", () => {
		expect(isNewerVersion("0.1.3", "0.1.2")).toBe(true);
		expect(isNewerVersion("0.1.2", "0.1.2")).toBe(false);
		expect(isNewerVersion("0.1.1", "0.1.2")).toBe(false);
		expect(isNewerVersion("0.10.0", "0.9.9")).toBe(true);
		expect(isNewerVersion("0.2.0-beta.5", "0.2.0-beta.4")).toBe(true);
		expect(isNewerVersion("0.2.0-beta.10", "0.2.0-beta.9")).toBe(true);
		expect(isNewerVersion("0.2.0", "0.2.0-beta.9")).toBe(true);
		expect(isNewerVersion("0.2.0-beta.1", "0.2.0")).toBe(false);
		expect(isNewerVersion("0.1.0", null)).toBe(true);
	});

	it("finds a version's own changelog section", () => {
		const changelog =
			"# Changelog\n\n## [Unreleased]\n\n## [0.2.0-beta.4] - 2026-12-10\n- x\n";
		expect(changelogHasVersion(changelog, "0.2.0-beta.4")).toBe(true);
		expect(changelogHasVersion(changelog, "0.2.0-beta.5")).toBe(false);
		expect(changelogHasVersion(changelog, "0.2.0-beta")).toBe(false);
	});

	it("names every version problem in plain words", () => {
		expect(
			versionProblems({
				tagVersion: "0.1.3",
				packageVersion: "0.1.3",
				published: "0.1.2",
			}),
		).toEqual([]);
		const problems = versionProblems({
			tagVersion: "0.1.2",
			packageVersion: "0.1.1",
			published: "0.1.2",
		});
		expect(problems).toHaveLength(2);
		expect(problems[0]).toContain("package.json says 0.1.1");
		expect(problems[1]).toContain("0.1.2 is already published");
		// The desktop's version comes from the tag alone.
		expect(
			versionProblems({
				tagVersion: "0.2.0-beta.5",
				packageVersion: null,
				published: "0.2.0-beta.4",
			}),
		).toEqual([]);
	});
});
