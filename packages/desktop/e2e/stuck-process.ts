import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import type { Cdp, Launched } from "../../../scripts/ademark/lib";

/** What a command printed: `ended` is null when it finished by itself, else why it did not. */
export type Ran = { out: string; ended: string | null };
export type Run = (command: string, args: string[], ms: number) => Promise<Ran>;

export const runFor: Run = (command, args, ms) =>
	new Promise((done) =>
		execFile(
			command,
			args,
			{ timeout: ms, killSignal: "SIGKILL", maxBuffer: 64 * 1024 * 1024 },
			(error, stdout, stderr) =>
				done({
					out: `${stdout}\n${stderr}`.trim(),
					ended: !error
						? null
						: error.killed
							? `stopped after ${Math.round(ms / 1000)} s, before it had an answer`
							: `failed (${error.code ?? error.signal ?? "no code"})`,
				}),
		),
	);

/** One line of `ps -axo pid=,ppid=,stat=,etime=,%cpu=,ucomm=,command=`. */
export function processLine(line: string) {
	const [pid, parent, state = ""] = line.trim().split(/\s+/);
	return { pid: Number(pid), parent: Number(parent), dead: state[0] === "Z" };
}

/** What a report may still wait for a look at the main process, and at its pages. */
const OWN_MS = 22_000;
const PAGE_MS = 9_000;
/** A start that shows no page of ours for this long is looked at while the wait goes on. */
const SILENT_MS = 25_000;
/** One look, on a loaded hosted Mac: `sample` took 42 s of a whole Electron (2026-12-24). */
const LOOK_MS = 60_000;

/**
 * The tools that say what a stuck process is doing. spindump also shows the
 * kernel's side and whom a thread waits for, but needs root, which only a
 * hosted Mac gives without a password (CI). `sample` without -mayDie, which
 * reads every name of Electron before it answers.
 */
const SAMPLE = {
	name: "sample",
	command: "/usr/bin/sample",
	args: (pid: number) => [String(pid), "1"],
};
const SPINDUMP = {
	name: "spindump",
	command: "/usr/bin/sudo",
	args: (pid: number) => [
		...["-n", "/usr/sbin/spindump", String(pid), "1", "10"],
		...["-onlyTarget", "-noBinary", "-stdout", "-timelimit", "60"],
	],
};
const toolsHere = () => (process.env.CI ? [SPINDUMP, SAMPLE] : [SAMPLE]);
const lookWith = async (
	tool: typeof SAMPLE,
	pid: number,
	ms: number,
	run: Run,
) => {
	const { out, ended } = await run(tool.command, tool.args(pid), ms);
	const stacks = out.split(/Total number in stack|^Binary Images:/m)[0] ?? "";
	return `--- ${tool.name} of ${pid}${ended ? `: ${ended}` : ""}\n${stacks.slice(0, 60_000)}`;
};

/** What both tools say of the main process: side by side, one that stalls does not cost the other. */
export type Look = { readonly said: string[]; readonly done: Promise<void> };
export function lookAtMain(app: number, ms = LOOK_MS, run: Run = runFor): Look {
	const tools = toolsHere();
	const said = tools.map(
		(tool) => `--- ${tool.name} of ${app}: no answer yet when this was written`,
	);
	const done = Promise.all(
		tools.map(async (tool, i) => {
			said[i] = await lookWith(tool, app, ms, run);
		}),
	).then(() => undefined);
	return { said, done };
}

const looks = new WeakMap<Launched, Look>();
/**
 * Looks at a starting app's main process while the wait for its page still
 * runs: after the whole wait the test's limit leaves the tools too little time
 * (2026-12-25: `sample` was cut off after 22 s with nothing). The returned
 * function ends the watch, once the page is there.
 */
export function watchSilentStart(app: Launched, afterMs = SILENT_MS) {
	if (process.platform !== "darwin") return () => undefined;
	const timer = setTimeout(() => looks.set(app, lookAtMain(app.pid)), afterMs);
	timer.unref();
	return () => {
		clearTimeout(timer);
		looks.delete(app);
	};
}

/**
 * What the app's stuck main process and its pages are doing (macOS). The main
 * process first: a look begun during the start, or one from now. A dead child
 * has nothing to look at.
 */
export async function sampleStuck(
	app: number,
	lines: readonly string[],
	run: Run = runFor,
	begun?: Look,
): Promise<string[]> {
	const pages = lines
		.filter((line) => /--type=renderer/.test(line))
		.map(processLine)
		.filter((one) => one.pid !== app && !one.dead)
		.slice(0, 2);
	const look = begun ?? lookAtMain(app, OWN_MS, run);
	let late: NodeJS.Timeout | undefined;
	await Promise.race([
		look.done,
		new Promise((done) => {
			late = setTimeout(done, OWN_MS + 500);
		}),
	]);
	clearTimeout(late);
	return [
		...look.said,
		...(await Promise.all(
			pages.map((one) => lookWith(SAMPLE, one.pid, PAGE_MS, run)),
		)),
	];
}

/** What a command printed; its error text when it failed. Never waits for long. */
const run = (command: string, args: string[]) =>
	new Promise<string>((done) =>
		execFile(
			command,
			args,
			{ timeout: 12_000, maxBuffer: 16 * 1024 * 1024 },
			(error, out) => done(out || String(error)),
		),
	);

/** The page's calls nobody answered and what each of the app's processes does. */
export async function hangReport(
	step: string,
	app: Launched | undefined,
	cdp: Cdp | undefined | null,
	/** Every process the app's main thread started (start-trail.cjs): a dead one has lost its command. */
	trail?: string,
) {
	const lines = [`at: ${step}`];
	lines.push(`unanswered calls: ${cdp?.unanswered().join(" | ") || "none"}`);
	if (!app?.pid) return lines.join("\n");
	const { pid } = app;
	const { exitCode, signalCode } = app.child;
	lines.push(`the app: pid ${pid}, exit ${exitCode ?? signalCode ?? "none"}`);
	const pages = await fetch(`http://127.0.0.1:${app.port}/json`, {
		signal: AbortSignal.timeout(3000),
	})
		.then((answer) => answer.json() as Promise<{ type: string; url: string }[]>)
		.then((list) => list.map((page) => `${page.type} ${page.url}`).join(", "))
		.catch((error: unknown) => `no answer (${String(error)})`);
	lines.push(`its pages: ${pages}`);
	const table = await run("ps", [
		"-axo",
		// (ucomm: what a dead child was, whose command is gone)
		"pid=,ppid=,stat=,etime=,%cpu=,ucomm=,command=",
	]);
	const processes = table
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => {
			const [own, parent] = line.split(/\s+/).map(Number);
			return own === pid || parent === pid;
		});
	lines.push("its processes:", ...processes.map((p) => p.slice(0, 1500)));
	if (trail)
		lines.push(
			"started by its main process, in order:",
			existsSync(trail)
				? readFileSync(trail, "utf8").trim().slice(-20_000) || "nothing"
				: "not recorded",
		);
	// macOS says what a stuck process is doing: the app's own and its pages'.
	if (process.platform === "darwin")
		lines.push(...(await sampleStuck(pid, processes, runFor, looks.get(app))));
	return lines.join("\n");
}
