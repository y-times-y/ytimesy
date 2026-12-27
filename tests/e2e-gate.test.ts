import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

/**
 * The `e2e` job of e2e.yml is what a pull request, a deploy and a desktop
 * release read. On 2026-12-22 (run 50955474146) two of three macOS jobs ran
 * out of time, GitHub reported the group's result as "abandoned", and the gate,
 * which only refused "failure" and "cancelled", passed.
 */
const workflow = readFileSync(".github/workflows/e2e.yml", "utf8");
const gate = workflow
	.slice(workflow.indexOf("- name: Every journey job that ran passed"))
	.split("run: |\n")[1]
	?.replace(/^ {10}/gm, "") as string;

function passes(results: Record<"plan" | "linux" | "journeys", string>) {
	const script = gate.replace(
		/\$\{\{ needs\.(\w+)\.result \}\}/g,
		(_, job: keyof typeof results) => results[job],
	);
	expect(script).not.toContain("${{");
	return spawnSync("bash", ["-e", "-c", script]).status === 0;
}
const good = { plan: "success", linux: "success", journeys: "success" };

describe("the e2e gate", () => {
	test("passes when every job passed or did not run", () => {
		expect(passes(good)).toBe(true);
		// A pull request runs no macOS job; a release tag only those.
		expect(passes({ ...good, journeys: "skipped" })).toBe(true);
		expect(passes({ ...good, plan: "skipped", linux: "skipped" })).toBe(true);
	});
	for (const job of ["plan", "linux", "journeys"] as const)
		for (const result of ["failure", "cancelled", "abandoned", ""])
			test(`fails when ${job} is "${result}"`, () => {
				expect(passes({ ...good, [job]: result })).toBe(false);
			});
});

/**
 * A desktop release skips the macOS journeys only when they passed on its very
 * commit; a skip for any other reason must not let a draft through.
 */
describe("a desktop release's draft", () => {
	const desktop = readFileSync(".github/workflows/desktop.yml", "utf8");
	const condition = desktop
		.slice(desktop.indexOf("\n  draft-release:"))
		.split("if: >-\n")[1]
		?.split("\n    runs-on:")[0]
		?.replace(/\s+/g, " ") as string;
	const drafts = (journeys: string, passed: string, build = "success") =>
		new Function(
			"needs",
			"github",
			"startsWith",
			"cancelled",
			`return Boolean(${condition.replaceAll("release-e2e", "journeys")});`,
		)(
			{
				preflight: { result: "success", outputs: { journeys: passed } },
				build: { result: build },
				journeys: { result: journeys },
			},
			{ event_name: "push", ref: "refs/tags/desktop-v0.2.0" },
			(text: string, start: string) => text.startsWith(start),
			() => false,
		);
	test("needs the macOS journeys, run now or passed on this commit", () => {
		expect(drafts("success", "")).toBe(true);
		expect(drafts("skipped", "passed")).toBe(true);
		expect(drafts("skipped", "")).toBe(false);
		for (const result of ["failure", "cancelled", "abandoned"]) {
			expect(drafts(result, "")).toBe(false);
			expect(drafts(result, "passed")).toBe(false);
		}
	});
	test("needs the build", () => {
		expect(drafts("skipped", "passed", "failure")).toBe(false);
	});
	test("counts only a green run on the tagged commit as passed", () => {
		expect(desktop).toContain(
			"actions/workflows/e2e-mac.yml/runs?head_sha=$GITHUB_SHA&status=success",
		);
	});
});
