import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";

type Workflow = {
	jobs: Record<
		string,
		{ if?: string; uses?: string; steps?: unknown[] } | undefined
	>;
};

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
	const script = job
		.split("run: |\n")[1]
		?.split(/^ {6}\S/m)[0]
		?.replace(/^ {10}/gm, "") as string;
	const verdict = (plan: string, linux: string, tested = "") =>
		spawnSync(
			"bash",
			[
				"-e",
				"-c",
				script
					.replaceAll("${{ needs.plan.result }}", plan)
					.replaceAll("${{ needs.linux.result }}", linux),
			],
			{ env: { ...process.env, TESTED: tested } },
		).status === 0;

	test("only journeys that ran and passed are green", () => {
		expect(verdict("success", "success")).toBe(true);
		// Cancelled journeys used to read as passed.
		for (const result of ["failure", "cancelled", "abandoned", "skipped", ""])
			expect(verdict("success", result)).toBe(false);
		expect(verdict("failure", "skipped")).toBe(false);
	});
	test("files that passed every journey on their pull request are green without a run", () => {
		expect(verdict("success", "skipped", "true")).toBe(true);
		expect(verdict("failure", "skipped", "true")).toBe(false);
	});
	test("only a pull request that ran every journey names its files", () => {
		const named = job.slice(job.indexOf("- name: Which files were tested"));
		expect(
			named.match(
				/if: \$\{\{ github\.event_name == 'pull_request' && needs\.plan\.outputs\.files == '' \}\}/g,
			),
		).toHaveLength(2);
	});
	test("a cancelled run gives no verdict", () => {
		expect(job).toContain("if: ${{ !cancelled() }}");
	});
	test("a run on main is never cut off by the next push", () => {
		const linux = readFileSync(".github/workflows/e2e-linux.yml", "utf8");
		for (const text of [workflow, linux])
			expect(text).toContain(
				"cancel-in-progress: ${{ github.event_name == 'pull_request' }}",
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
	const desktop = parse(
		readFileSync(".github/workflows/desktop.yml", "utf8"),
	) as Workflow;
	const mac = parse(
		readFileSync(".github/workflows/e2e-mac.yml", "utf8"),
	) as Workflow;

	test("a version waits for both halves of the short set", () => {
		for (const shard of [1, 2]) {
			expect(desktop.jobs[`release-journeys-${shard}`]).toMatchObject({
				uses: "./.github/workflows/e2e-mac.yml",
				with: { shard, shards: 2, short: true, retry: true },
			});
			expect(desktop.jobs["draft-release"]?.if).toContain(
				`needs.release-journeys-${shard}.outputs.passed == 'true'`,
			);
		}
	});
	test("a Mac job GitHub never started is asked for again, one that ran is not", () => {
		const tries: [Workflow, string, string][] = [
			[mac, "second", "first"],
			[mac, "third", "second"],
			[desktop, "build-second", "build"],
			[desktop, "build-third", "build-second"],
		];
		for (const [file, next, before] of tries) {
			expect(file.jobs[next]?.if).toContain(
				`(needs.${before}.result == 'abandoned' || needs.${before}.result == 'cancelled') && needs.${before}.outputs.started != 'true'`,
			);
			expect(file.jobs[next]?.steps).toEqual(file.jobs[before]?.steps);
			expect(file.jobs[before]?.steps?.[0]).toMatchObject({ id: "started" });
		}
		// A passing try is the last thing its steps say.
		expect(mac.jobs.first?.steps?.at(-1)).toMatchObject({ id: "passed" });
	});
	test("the full Mac set runs nightly and by hand, not on each push to main", () => {
		const jobs = (parse(workflow) as Workflow).jobs;
		expect(jobs.journeys?.if).toBe(
			"${{ github.event_name == 'schedule' || github.event_name == 'workflow_dispatch' }}",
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

describe("files a pull request already ran every journey on (journeys-tested.sh)", () => {
	const ask = (event: string, answer: string) => {
		const dir = mkdtempSync(join(tmpdir(), "journeys-tested-"));
		const out = join(dir, "out");
		writeFileSync(out, "");
		writeFileSync(join(dir, "gh"), `#!/bin/sh\n${answer}\n`, { mode: 0o755 });
		const run = spawnSync("bash", ["packages/desktop/e2e/journeys-tested.sh"], {
			env: {
				...process.env,
				PATH: `${dir}:${process.env.PATH}`,
				GITHUB_OUTPUT: out,
				GITHUB_EVENT_NAME: event,
				GITHUB_REPOSITORY: "o/r",
			},
		});
		expect(run.status).toBe(0);
		const said = readFileSync(out, "utf8");
		rmSync(dir, { recursive: true });
		expect(said).toMatch(/^tree=[0-9a-f]{40}$/m);
		return said.includes("tested=true");
	};
	test("a push skips them only on a clear yes", () => {
		expect(ask("push", "echo 1")).toBe(true);
		expect(ask("push", "echo 0")).toBe(false);
		expect(ask("push", "echo oops")).toBe(false);
		expect(ask("push", "exit 1")).toBe(false);
	});
	test("a pull request, a nightly run and one by hand always run theirs", () => {
		for (const event of ["pull_request", "schedule", "workflow_dispatch"])
			expect(ask(event, "echo 1")).toBe(false);
	});
});
