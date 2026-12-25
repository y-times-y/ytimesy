import { execFile } from "node:child_process";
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

/** Reading the names of a whole Electron takes `sample` longer than its one second of looking. */
const OWN_MS = 22_000;
const PAGE_MS = 9_000;

/**
 * What the app's stuck main process and its pages are doing (macOS `sample`).
 * The main process first and alone: four at once ran out of time together and
 * left nothing (2026-12-24). A dead child has nothing to look at.
 */
export async function sampleStuck(
	app: number,
	lines: readonly string[],
	run: Run = runFor,
): Promise<string[]> {
	const look = async (pid: number, ms: number) => {
		const { out, ended } = await run(
			"/usr/bin/sample",
			[String(pid), "1", "-mayDie"],
			ms,
		);
		const stacks = out.split("Total number in stack")[0] ?? "";
		return `--- sample of ${pid}${ended ? `: ${ended}` : ""}\n${stacks.slice(0, 30_000)}`;
	};
	const pages = lines
		.filter((line) => /--type=renderer/.test(line))
		.map(processLine)
		.filter((one) => one.pid !== app && !one.dead)
		.slice(0, 2);
	return [
		await look(app, OWN_MS),
		...(await Promise.all(pages.map((one) => look(one.pid, PAGE_MS)))),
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
	lines.push("its processes:", ...processes.map((p) => p.slice(0, 220)));
	// macOS says what a stuck process is doing: the app's own and its pages'.
	if (process.platform === "darwin")
		lines.push(...(await sampleStuck(pid, processes)));
	return lines.join("\n");
}
