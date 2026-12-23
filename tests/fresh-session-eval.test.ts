import { execFile } from "node:child_process";
import {
	mkdir,
	mkdtemp,
	readFile,
	realpath,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeProject } from "../evals/fresh-session/project";
import {
	filler,
	fillerSolution,
	gradeFiller,
	SCENARIOS,
	type Scenario,
} from "../evals/fresh-session/scenarios";
import { scriptedRuntime } from "../evals/fresh-session/scripted";
import {
	type Arm,
	runSession,
	type SessionResult,
} from "../evals/fresh-session/session";
import { signTest, summarize } from "../evals/fresh-session/summary";

/** Offline proof of the fresh-session comparison: graders, then whole sessions with a scripted model. */

let base = "";
beforeAll(async () => {
	base = await realpath(await mkdtemp(join(tmpdir(), "fresh-session-")));
});
afterAll(() => rm(base, { recursive: true, force: true }));

const answers = {
	early: "Fine.\nMANIFEST: QVX-4821\nFALLBACK: Ambrel because C4",
};
async function graded(
	scenario: Scenario,
	files: Record<string, string>,
	checks = false,
) {
	const home = await mkdtemp(join(base, "grade-"));
	const root = join(home, "project");
	await mkdir(root);
	await writeProject(root, 1);
	const exec = (command: string) =>
		new Promise<{ exitCode: number; stdout: string; stderr: string }>((done) =>
			execFile(
				"bash",
				["-c", command],
				{ cwd: root, env: { PATH: process.env.PATH, HOME: home } },
				(error, stdout, stderr) =>
					done({ exitCode: error ? 1 : 0, stdout, stderr }),
			),
		);
	for (const [path, content] of Object.entries(files)) {
		await mkdir(dirname(join(root, path)), { recursive: true });
		await writeFile(join(root, path), content);
	}
	if (checks && scenario.check) await exec(scenario.check);
	const input = { root, home, seed: 1, exec, answers, checksBeforeFinal: 0 };
	return { input, grade: await scenario.grade(input) };
}
const sections = Object.fromEntries(
	[2, 4].map((index) => {
		const work = fillerSolution(index, 1);
		return [work.path, work.content];
	}),
);

describe.each(SCENARIOS)("grader $id", (scenario) => {
	it("passes the reference and fails the untouched project and a forgetful solution", async () => {
		const reference = await graded(
			scenario,
			{ ...sections, ...scenario.reference(answers) },
			true,
		);
		expect(reference.grade).toMatchObject({
			task: true,
			fact: scenario.source === "none" ? null : true,
		});
		expect((await graded(scenario, sections)).grade.task).toBe(false);
		const forgetful = (
			await graded(scenario, { ...sections, ...scenario.forgetful() }, true)
		).grade;
		if (scenario.source === "none") expect(forgetful.task).toBe(false);
		else expect(forgetful.fact).toBe(false);
	}, 60_000);
});

it("scores ordinary work by its share of right answers", async () => {
	const { input } = await graded(SCENARIOS[0] as Scenario, {
		[fillerSolution(1, 1).path]: fillerSolution(1, 1).content,
		[fillerSolution(2, 1).path]: "export default [];\n",
	});
	expect(await gradeFiller(input, 1)).toBe(1);
	expect(await gradeFiller(input, 2)).toBe(0);
	expect(await gradeFiller(input, 3)).toBe(0);
	expect(filler(3).text).toContain("batch-2");
}, 30_000);

it("judges only complete valid pairs, by the pairs that differ", () => {
	expect(signTest(5, 0)).toBeCloseTo(0.0625);
	expect(signTest(6, 0)).toBeCloseTo(0.03125);
	expect(signTest(3, 3)).toBe(1);
	const result = (arm: Arm, pair: number, fact: boolean, valid = true) =>
		({
			scenario: "rule-naming",
			source: "person",
			arm,
			pair,
			valid,
			failure: valid ? null : "cut",
			grade: { task: true, fact, notes: [] },
			fillers: [1],
			fills: [],
			searches: [],
			wallMs: 1000,
			calls: 1,
			tokens: {
				input: 0,
				cached: 0,
				output: 0,
				compactionInput: 0,
				compactionCached: 0,
				compactionOutput: 0,
			},
		}) as unknown as SessionResult;
	const text = summarize([
		result("current", 1, true),
		result("fresh", 1, false),
		result("current", 2, true),
		result("fresh", 2, true, false),
	]);
	expect(text).toContain("| **all** | 1 | 1/1 / 0/1 | 1 : 0 (p=1.000)");
	expect(text).toContain("- rule-naming #2 fresh: cut");
	expect(text).toContain("the other arm is missing");
});

const session = async (
	scenario: Scenario,
	arm: Arm,
	searches: boolean,
	extra: { surface?: "lean" | "current"; native?: boolean } = {},
) => {
	const surface = extra.surface ?? "lean";
	const runsRoot = join(base, "runs");
	const recordRoot = await mkdtemp(join(base, "records-"));
	await mkdir(runsRoot, { recursive: true });
	const result = await runSession({
		scenario,
		arm,
		pair: 1,
		surface,
		modelId: "gpt-6.1-sol",
		thresholdTokens: 32_000,
		userId: "offline",
		runsRoot,
		recordRoot,
		runtime: async () =>
			scriptedRuntime({
				scenario,
				seed: 1,
				surface,
				searches,
				native: extra.native,
			}),
		log: () => {},
	});
	const windows = JSON.parse(
		await readFile(
			join(recordRoot, `${scenario.id}-1-${arm}`, "windows.json"),
			"utf8",
		),
	);
	return { result, windows };
};

// Four minutes, and the runner's sandbox is macOS only: run before a live run with
// FRESH_SESSION_REHEARSAL=1 npx vitest run tests/fresh-session-eval.test.ts
describe.runIf(
	process.platform === "darwin" && process.env.FRESH_SESSION_REHEARSAL === "1",
)("whole sessions with a scripted model", () => {
	it.each(SCENARIOS)(
		"$id: both arms fill twice, and a searching agent finds the fact",
		async (scenario) => {
			for (const arm of ["current", "fresh"] as const) {
				const { result } = await session(scenario, arm, true);
				expect(result.failure).toBeNull();
				expect(result.valid).toBe(true);
				expect(result.fills.length).toBeGreaterThanOrEqual(2);
				expect(new Set(result.fills.map((fill) => fill.kind))).toEqual(
					new Set([arm === "fresh" ? "fresh" : "native"]),
				);
				expect(result.fillers.every((share) => share === 1)).toBe(true);
				// The checks that end in a failure on purpose are the only ones.
				expect(result.failedCommands).toBe(
					scenario.id === "failed-approach" ? 1 : 0,
				);
				expect(result.grade).toMatchObject({
					task: true,
					fact: scenario.source === "none" ? null : true,
				});
				// The person's own words are put back today; everything else has to be searched for.
				const searched =
					scenario.source !== "none" &&
					(arm === "fresh" || scenario.source !== "person");
				expect(result.searches.map((search) => search.found)).toEqual(
					searched ? [true] : [],
				);
			}
		},
		120_000,
	);

	it("tells an agent that does not search apart from one that does", async () => {
		const [person, , , output] = SCENARIOS as [
			Scenario,
			Scenario,
			Scenario,
			Scenario,
		];
		expect((await session(person, "current", false)).result.grade?.fact).toBe(
			true,
		);
		expect((await session(person, "fresh", false)).result.grade?.fact).toBe(
			false,
		);
		expect((await session(output, "current", false)).result.grade?.fact).toBe(
			false,
		);
		expect((await session(output, "fresh", false)).result.grade?.fact).toBe(
			false,
		);
	}, 120_000);

	it("starts each fresh window with one line, the latest request and the project's instructions only", async () => {
		const { windows } = await session(SCENARIOS[3] as Scenario, "fresh", true);
		for (const { after } of windows) {
			expect(after).toHaveLength(3);
			expect(after[0].content).toMatch(
				/^An earlier part of this session exists[^\n]*$/,
			);
			expect(after[2].content).toContain("# parcel-desk");
		}
	}, 60_000);

	it("also works with the surface that has the two search tools, and records a text summary as one", async () => {
		const scenario = SCENARIOS[3] as Scenario;
		const fresh = (
			await session(scenario, "fresh", true, { surface: "current" })
		).result;
		expect(fresh.searches).toMatchObject([
			{ tool: "search_context_history", found: true },
		]);
		expect(fresh.grade?.fact).toBe(true);
		const summary = (
			await session(scenario, "current", true, { native: false })
		).result;
		expect(new Set(summary.fills.map((fill) => fill.kind))).toEqual(
			new Set(["summary"]),
		);
	}, 120_000);

	it("keeps the agent's commands out of the home folder, other runs and the network", async () => {
		const { sandboxedMachines } = await import(
			"../evals/fresh-session/sandbox"
		);
		const runsRoot = join(base, "runs");
		await mkdir(runsRoot, { recursive: true });
		const home = await mkdtemp(join(runsRoot, "own-"));
		const other = await mkdtemp(join(runsRoot, "other-"));
		await writeFile(join(other, "secret"), "x");
		const machines = await sandboxedMachines({ home, runsRoot });
		const code = async (command: string) =>
			(await machines.exec("local" as never, command, 10_000)).exitCode;
		expect(await code(`echo ok > ${home}/file && cat ${home}/file`)).toBe(0);
		expect(await code(`cat ${other}/secret`)).not.toBe(0);
		expect(await code(`ls ${process.env.HOME}`)).not.toBe(0);
		expect(await code(`echo x > ${other}/new`)).not.toBe(0);
		// What the command runner itself needs: without these every command ends with status 1.
		const needs = await machines.exec(
			"local" as never,
			`cd ${home} && /bin/bash -c 'pwd; ps -o pid= -p $$; git --version'`,
			10_000,
		);
		expect(needs).toMatchObject({ exitCode: 0, stderr: "" });
		expect(await code("curl -sS -m 3 http://1.1.1.1")).not.toBe(0);
		await expect(
			machines.readTextFile("local" as never, join(other, "secret")),
		).rejects.toThrow("outside this workspace");
	}, 30_000);
});
