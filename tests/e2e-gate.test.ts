import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

/**
 * The `e2e` job of e2e.yml is what a nightly run and a desktop release read
 * (a pull request and a deploy read `linux-journeys`). On 2026-12-22 (run 50955474146) two of three macOS jobs ran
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

describe("the Linux journeys' own result", () => {
	const job = workflow.slice(
		workflow.indexOf("\n  linux-journeys:"),
		workflow.indexOf("\n  e2e:"),
	);
	const script = job.split("run: |\n")[1]?.replace(/^ {10}/gm, "") as string;
	const verdict = (plan: string, linux: string) =>
		spawnSync("bash", [
			"-e",
			"-c",
			script
				.replaceAll("${{ needs.plan.result }}", plan)
				.replaceAll("${{ needs.linux.result }}", linux),
		]).status === 0;

	test("only journeys that ran and passed are green", () => {
		expect(verdict("success", "success")).toBe(true);
		// Cancelled journeys used to read as passed.
		for (const result of ["failure", "cancelled", "abandoned", "skipped", ""])
			expect(verdict("success", result)).toBe(false);
		expect(verdict("failure", "skipped")).toBe(false);
	});
	test("a cancelled run gives no verdict, and a release tag has no Linux journeys", () => {
		expect(job).toContain(
			"if: ${{ !cancelled() && !startsWith(github.ref, 'refs/tags/') }}",
		);
	});
	test("a run by hand does not cancel the one of a push", () => {
		const linux = readFileSync(".github/workflows/e2e-linux.yml", "utf8");
		const group = (text: string) => text.match(/^ {2}group: (.*)$/m)?.[1];
		for (const text of [workflow, linux])
			expect(group(text)).toContain("format('-{0}', github.run_id)");
	});
});

describe("the journeys a release waits for", () => {
	test("every version waits for the short set; 0.2.0 was promised the full one", () => {
		const desktop = readFileSync(".github/workflows/desktop.yml", "utf8");
		expect(desktop).toMatch(
			/uses: \.\/\.github\/workflows\/e2e\.yml[\s\S]{0,350}github\.ref_name == 'desktop-v0\.2\.0' && 'full' \|\| 'short'/,
		);
	});
	test("the full Mac set runs nightly and by hand, not on each push to main", () => {
		const job = workflow.slice(workflow.indexOf("\n  journeys:"));
		const condition = job.match(/if: (.*)/)?.[1];
		// A release's call is a push too: its `set` tells it apart.
		expect(condition).toBe(
			"${{ inputs.set != '' || github.event_name == 'schedule' || github.event_name == 'workflow_dispatch' }}",
		);
		expect(workflow).toContain("schedule:");
	});
	test("every journey the short set names exists, once", () => {
		const names = ["core", "release"].flatMap((list) =>
			readFileSync(`packages/desktop/e2e/${list}-journeys.txt`, "utf8")
				.split("\n")
				.filter((line) => line && !line.startsWith("#")),
		);
		expect(new Set(names).size).toBe(names.length);
		expect(
			names.filter(
				(name) => !existsSync(`packages/desktop/e2e/journeys/${name}.e2e.ts`),
			),
		).toEqual([]);
	});
});
