// `pnpm check:desktop-perf`: the desktop app's speed budgets, against a built app.
//
//   pnpm check:desktop-perf                  # hidden dev Electron from packages/desktop/dist (no window ever)
//   pnpm check:desktop-perf --packaged       # the packaged app (pnpm dist:dir); it opens a window
//   pnpm check:desktop-perf --update         # rewrite the budgets from this run (see the README)
//
// It starts its own stack (own ports, throwaway database in the rehearsal
// container), runs the fast subset of measure.ts (cold start, relaunch, new
// thread, typing, long thread, idle CPU over 20 s, memory at rest), compares
// the medians with scripts/ademark/perf-budgets.json, prints a table and exits
// 1 when any metric is over its budget or was not produced.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
	appendFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
	type BudgetFile,
	budgetFrom,
	compare,
	failed,
	table,
} from "./perf-budget";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		runs: { type: "string", default: "5" },
		packaged: { type: "boolean", default: false },
		"local-first": { type: "boolean", default: false },
		budgets: { type: "string" },
		update: { type: "boolean", default: false },
		"report-only": { type: "boolean", default: false },
		// Run although the machine is busy (the verdict is then not trustworthy).
		"allow-busy": { type: "boolean", default: false },
		// Seconds to wait first for a busy machine to come to rest (a CI runner
		// that has just built the app).
		settle: { type: "string", default: "0" },
	},
});
const root = resolve(import.meta.dirname, "../..");
const budgetsFile = values.budgets
	? resolve(values.budgets)
	: join(import.meta.dirname, "perf-budgets.json");
const out = values.out
	? resolve(values.out)
	: mkdtempSync(join(tmpdir(), "desktop-perf-"));
mkdirSync(out, { recursive: true });

const desktop = join(root, "packages/desktop");
const electron = join(
	desktop,
	"node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
);
const env: NodeJS.ProcessEnv = { ...process.env };
if (!values.packaged) {
	// The development build of the same sources, windows never shown or focused
	// (dev-hooks.ts honours this only when the app is not packaged).
	if (process.platform === "darwin") env.ADEMARK_APP = electron;
	env.ADEMARK_APP_DIR = desktop;
	env.YTIMESY_DEV_HIDE_WINDOW = "1";
}
env.YTIMESY_DEV_AUTO_RECOVERY_FILE = join(out, "recovery.txt");

// A budget check on a busy machine measures the machine: a load average over
// 3 doubled every number in the runs of 2026-12-05. Refuse, do not fail.
const BUSY_LOAD = 3;
const busy = () => loadavg()[0]! > BUSY_LOAD;
const settleUntil = Date.now() + Number(values.settle) * 1000;
while (busy() && Date.now() < settleUntil)
	await new Promise((done) => setTimeout(done, 5000));
console.log(`Load average at the start: ${loadavg()[0]?.toFixed(1)}.`);
if (busy() && !values["allow-busy"]) {
	console.error(
		`The machine is busy (load average ${loadavg()[0]!.toFixed(1)}, limit ${BUSY_LOAD}): the numbers would not be comparable with the budgets. Quit other work, or pass --allow-busy.`,
	);
	process.exit(3);
}

const node = ["--import", "tsx"];
let stack: ChildProcess | undefined;
const stopStack = () => stack?.kill("SIGTERM");
process.on("exit", stopStack);
for (const signal of ["SIGINT", "SIGTERM"] as const)
	process.on(signal, () => process.exit(130));

function startStack() {
	return new Promise<void>((done, fail) => {
		stack = spawn(
			process.execPath,
			[
				...node,
				join(import.meta.dirname, "stack.ts"),
				"--out",
				out,
				...(values["local-first"] ? [] : ["--no-local-first"]),
			],
			{ cwd: root, env, stdio: ["ignore", "pipe", "inherit"] },
		);
		stack.once("exit", (code) => fail(new Error(`stack exited ${code}`)));
		let buffer = "";
		stack.stdout?.on("data", (chunk: Buffer) => {
			buffer += chunk.toString();
			if (buffer.includes("READY")) done();
		});
	});
}

function measure(tests: string, extra: string[] = []) {
	const result = spawnSync(
		process.execPath,
		[
			...node,
			join(import.meta.dirname, "measure.ts"),
			"--out",
			out,
			"--tests",
			tests,
			...extra,
		],
		{ cwd: root, env, stdio: ["ignore", "inherit", "inherit"] },
	);
	if (result.status !== 0) throw new Error(`measure ${tests} failed`);
}

try {
	console.log(`desktop perf check, out ${out}`);
	await startStack();
	measure("setup");
	// A discarded warm-up: the first launches after the stack starts also pay for
	// the web Worker's first renders and the OS file cache (1.5 s cold vs 0.7 s).
	measure("cold,relaunch", ["--runs", "2"]);
	measure("cold,relaunch,newthread,typing,longthread", [
		"--runs",
		String(values.runs),
	]);
	measure("quickrest", ["--memory-runs", "3"]);
} finally {
	stopStack();
}

const results = JSON.parse(readFileSync(join(out, "results.json"), "utf8"));
const file = JSON.parse(readFileSync(budgetsFile, "utf8")) as BudgetFile;

if (values.update) {
	const metrics = Object.fromEntries(
		Object.entries(file.metrics).map(([name, budget]) => {
			const measured = results[budget.result]?.[budget.stat];
			if (typeof measured !== "number")
				throw new Error(`no result for ${name}; nothing updated`);
			const step = budget.unit === "ms" || budget.unit === "MB" ? 1 : 0.01;
			return [
				name,
				{
					...budget,
					measured,
					budget: budgetFrom(measured, 0.15, step),
				},
			];
		}),
	);
	writeFileSync(
		budgetsFile,
		`${JSON.stringify({ ...file, measuredOn: new Date().toISOString().slice(0, 10), metrics }, null, "\t")}\n`,
	);
	console.log(`budgets rewritten (measured + 15%) in ${budgetsFile}`);
	process.exit(0);
}

const loadAfter = loadavg()[0]!;
const rows = compare(file, results);
console.log(`\n${table(rows)}\n`);
if (process.env.GITHUB_STEP_SUMMARY)
	appendFileSync(
		process.env.GITHUB_STEP_SUMMARY,
		`Load average after the run: ${loadAfter.toFixed(1)}\n\n\`\`\`\n${table(rows)}\n\`\`\`\n`,
	);
if (failed(rows) && busy() && !values["allow-busy"]) {
	console.error(
		`Over budget, but the machine got busy during the run (load average ${loadAfter.toFixed(1)}): inconclusive, run it again on a quiet machine.`,
	);
	process.exit(3);
}
if (failed(rows)) {
	console.error(
		"Desktop performance budget exceeded (or a metric is missing). If the slowdown is intended, update the budget: see scripts/ademark/README.md.",
	);
	process.exit(values["report-only"] ? 0 : 1);
}
console.log("Desktop performance within budget.");
