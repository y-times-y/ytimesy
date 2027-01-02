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
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const LIST = "tests/known-type-errors.txt";
const PROJECTS = [
	"tsconfig.json",
	"tsconfig.workflows.json",
	"tsconfig.edge-executor.json",
];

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

const remembered = (project: string) => `.ytimesy/${project}.tsbuildinfo`;

function check(project: string) {
	return new Promise<ReturnType<typeof typeErrors>>((resolve, reject) => {
		const tsc = spawn(
			"node_modules/.bin/tsc",
			[
				"--noEmit",
				"--pretty",
				"false",
				"--project",
				project,
				// The last check's results, kept per checkout (gitignored): the
				// next one reads only what a change can affect, and reports the
				// same errors. 42 s from nothing, 13 s after an edit (2027-01-01).
				"--incremental",
				"--tsBuildInfoFile",
				remembered(project),
			],
			{ stdio: ["ignore", "pipe", "inherit"] },
		);
		let output = "";
		tsc.stdout.on("data", (chunk) => {
			output += chunk;
		});
		tsc.on("error", reject);
		tsc.on("close", (code) => {
			const errors = typeErrors(output, project);
			// It stopped without saying why (out of memory): never a pass.
			if (code !== 0 && !errors.length)
				reject(new Error(`tsc ${project} exited ${code}: ${output}`));
			else resolve(errors);
		});
	});
}

async function main() {
	const write = process.argv.includes("--write");
	const fromNothing = () => {
		for (const project of PROJECTS)
			rmSync(remembered(project), { force: true });
	};
	if (write) fromNothing();
	const hadResults = PROJECTS.some((project) =>
		existsSync(remembered(project)),
	);
	const checkAll = async () => (await Promise.all(PROJECTS.map(check))).flat();
	let errors = await checkAll();
	if (write) {
		const lines = errors.map(({ key }) => key).sort();
		writeFileSync(LIST, `${lines.join("\n")}\n`);
		console.log(`${lines.length} type errors listed in ${LIST}.`);
		return;
	}
	const known = readFileSync(LIST, "utf8").split("\n").filter(Boolean);
	let { fresh, fixed } = newTypeErrors(errors, known);
	if (hadResults && (fresh.length || fixed.length)) {
		// From remembered results tsc reads files in another order, and some
		// errors then come out worded differently, or not at all in a full check
		// (2027-01-01: 17 in a file nobody had touched). A full check decides.
		console.log("Checking again from nothing to be sure.");
		fromNothing();
		errors = await checkAll();
		({ fresh, fixed } = newTypeErrors(errors, known));
	}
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
