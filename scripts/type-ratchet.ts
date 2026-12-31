/**
 * The type check as a gate, for a codebase that is not clean yet:
 *
 *   node --import tsx scripts/type-ratchet.ts [--write]
 *
 * Checks every project (a plain `a && b` stopped at the first with an error,
 * so the later ones were never read) and fails on an error that
 * tests/known-type-errors.txt does not list. Lines carry no line number, so
 * moving code adds nothing; the same error twice in a file is two lines.
 * `--write` rewrites the list: only to remove fixed errors, never to pass.
 */
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { totalmem } from "node:os";
import { pathToFileURL } from "node:url";

const LIST = "tests/known-type-errors.txt";
const PROJECTS = [
	"tsconfig.json",
	"tsconfig.workflows.json",
	"tsconfig.edge-executor.json",
];

/** Measured 2026-12-31: the app's check peaks at 3.9 GB, the edge's at 1.7 GB. */
const MEGABYTES_FOR_THE_LARGEST = 5_500;
const MEGABYTES_FOR_ALL_AT_ONCE = 10_000;
/** Node's own limit is about 2 GB on an 8 GB machine, too little for the app. */
const HEAP_MEGABYTES = 5_120;

/**
 * How a machine of this size can check the types. On a 4 GB one the kernel
 * kills the check, or a swap file made for it fills the disk, so it is refused.
 */
export function planFor(memoryMegabytes: number) {
	if (memoryMegabytes < MEGABYTES_FOR_THE_LARGEST) return "refuse";
	return memoryMegabytes < MEGABYTES_FOR_ALL_AT_ONCE ? "in-turn" : "at-once";
}

function machineMegabytes() {
	// A container's limit, or a huge number (0 on older kernels) without one.
	const limit = process.constrainedMemory() || Number.POSITIVE_INFINITY;
	return Math.floor(Math.min(totalmem(), limit) / 1_048_576);
}

/**
 * The desktop app and its proofs need Electron's types, which only its own
 * install has: `pnpm typecheck` in packages/desktop checks them (desktop.yml).
 */
const ELSEWHERE = /^(packages\/desktop|scripts\/browser-tools-proof)\//;

/** `tsc --pretty false` output as lines without positions, and where each was seen. */
export function typeErrors(output: string, project: string) {
	return output.split("\n").flatMap((line) => {
		const found = line.match(/^(.+?)\((\d+),\d+\): error (TS\d+): (.*)$/);
		if (!found) {
			// An error with no file: the project itself cannot be checked.
			const whole = line.match(/^error (TS\d+): (.*)$/);
			return whole
				? [{ key: `${project} ${whole[1]}: ${whole[2]}`, at: project }]
				: [];
		}
		const [, file, row, code, message] = found;
		if (ELSEWHERE.test(file as string)) return [];
		return [
			{
				key: `${project} ${file} ${code}: ${(message as string).slice(0, 160).trim()}`,
				at: `${file}:${row}`,
			},
		];
	});
}

/** Errors beyond the listed ones, counting repeats, and listed ones now gone. */
export function newTypeErrors<T extends { readonly key: string }>(
	errors: readonly T[],
	known: readonly string[],
) {
	const left = new Map<string, number>();
	for (const line of known) left.set(line, (left.get(line) ?? 0) + 1);
	const fresh = errors.filter(({ key }) => {
		const count = left.get(key) ?? 0;
		if (count) left.set(key, count - 1);
		return !count;
	});
	const fixed = [...left].flatMap(([line, count]) =>
		Array<string>(count).fill(line),
	);
	return { fresh, fixed };
}

function check(project: string) {
	return new Promise<ReturnType<typeof typeErrors>>((resolve, reject) => {
		const tsc = spawn(
			"node_modules/.bin/tsc",
			["--noEmit", "--pretty", "false", "--project", project],
			{
				stdio: ["ignore", "pipe", "inherit"],
				env: {
					...process.env,
					NODE_OPTIONS: `--max-old-space-size=${HEAP_MEGABYTES} ${process.env.NODE_OPTIONS ?? ""}`,
				},
			},
		);
		let output = "";
		tsc.stdout.on("data", (chunk) => {
			output += chunk;
		});
		tsc.on("error", reject);
		tsc.on("close", (code, signal) => {
			const errors = typeErrors(output, project);
			// It stopped without saying why (out of memory): never a pass.
			if (code !== 0 && !errors.length)
				reject(
					new Error(
						`tsc ${project} stopped (${signal ?? `exit ${code}`}) without a result, most likely out of memory. ${output}`,
					),
				);
			else resolve(errors);
		});
	});
}

async function checkInTurn(projects: readonly string[]) {
	const errors: Awaited<ReturnType<typeof check>> = [];
	for (const project of projects) errors.push(...(await check(project)));
	return errors;
}

async function main() {
	const memory = machineMegabytes();
	const plan = planFor(memory);
	if (plan === "refuse") {
		console.error(
			`The type check needs a machine with ${MEGABYTES_FOR_THE_LARGEST} MB of memory; this one has ${memory} MB, so it did not run. Push the branch and let CI check it, or use a larger machine. Do not add a swap file: it can fill the disk.`,
		);
		process.exitCode = 1;
		return;
	}
	const errors =
		plan === "at-once"
			? (await Promise.all(PROJECTS.map(check))).flat()
			: await checkInTurn(PROJECTS);
	if (process.argv.includes("--write")) {
		const lines = errors.map(({ key }) => key).sort();
		writeFileSync(LIST, `${lines.join("\n")}\n`);
		console.log(`${lines.length} type errors listed in ${LIST}.`);
		return;
	}
	const known = readFileSync(LIST, "utf8").split("\n").filter(Boolean);
	const { fresh, fixed } = newTypeErrors(errors, known);
	if (fixed.length)
		console.log(
			`${fixed.length} listed type errors are gone; delete them from ${LIST}:\n${fixed.join("\n")}`,
		);
	if (!fresh.length) return console.log("No new type errors.");
	console.error(`${fresh.length} new type errors:`);
	for (const { key, at } of fresh) console.error(`${at}  ${key}`);
	process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
