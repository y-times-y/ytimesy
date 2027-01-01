/**
 * The test files a CI run needs, one per line, for `vitest run` (ci.yml):
 *
 *   node --import tsx scripts/test-plan.ts [origin/main] > files.txt
 *
 * A pull request (a base is given) runs the tests its changes reach through
 * imports, and the tests that read or run files themselves, whose reach no
 * import shows (`alwaysRuns`). An empty output means every test: no base (main, by hand), or
 * a change to the database, sign-in, what keeps people's work, or the tests'
 * own setup. main runs every test after each merge (docs/releases.md).
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const TEST = /\.test\.tsx?$/;

const EVERY_TEST = [
	// The tests' own setup and the dependencies.
	/^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|tsconfig.*\.json|vitest\.config\.ts)$/,
	/^\.github\/workflows\/ci\.yml$/,
	/^scripts\/(test-plan|test-ratchet|merge-vitest-reports|vitest-shards)\.ts$/,
	// The database.
	/^supabase\//,
	// Sign-in, keys and who may do what.
	/(^|[/-])(auth|sign-in|sign-out|sign-up|sealed|encrypted|secrets?|keyring|crypto|permissions?)([/.-]|$)/,
	// What keeps, moves or deletes people's work.
	/(^|[/-])(store-chats|handoff|git-proxy|checkpoints?|delete|sweep|archive|snapshot|storage-guard|api-turns|active-turn|agent-sessions?)([/.-]|$)/,
];

/** The first changed file that calls for every test, or null. */
export function needsEveryTest(changed: readonly string[]): string | null {
	return (
		changed.find(
			(file) => !TEST.test(file) && EVERY_TEST.some((rule) => rule.test(file)),
		) ?? null
	);
}

const SLOW = JSON.parse(
	readFileSync(new URL("../tests/slow-files.json", import.meta.url), "utf8"),
) as Record<string, number>;

const READS_OR_RUNS =
	/\b(readFile|readdir|glob|existsSync|spawn|exec(File|Sync)?\b|execFileSync|import\.meta\.glob)/;
const IMPORTS_OURS = /\bfrom "(\.\.?\/|#\/)|\bimport\("(\.\.?\/|#\/)/;

/**
 * Whether a test runs for every change: it reads files or starts programs by
 * itself. A slow one only when it imports nothing of ours; the slow `.sql`
 * tests read the migrations, and a change to those runs every test.
 */
export function alwaysRuns(file: string, source: string): boolean {
	if (!READS_OR_RUNS.test(source)) return false;
	if (!(file in SLOW)) return true;
	return !file.includes(".sql.") && !IMPORTS_OURS.test(source);
}

const lines = (command: string, args: readonly string[]) =>
	execFileSync(command, args, {
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
		stdio: ["ignore", "pipe", "inherit"],
	})
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);

function main() {
	const base = process.argv[2];
	if (!base) return console.error("Every test: this is not a pull request.");
	const why = needsEveryTest(
		lines("git", ["diff", "--name-only", `${base}...HEAD`]),
	);
	if (why) return console.error(`Every test: ${why} changed.`);
	const list = (...args: string[]) =>
		lines("pnpm", ["exec", "vitest", "list", "--filesOnly", ...args]).filter(
			(line) => TEST.test(line),
		);
	const all = list();
	const reached = new Set(list("--changed", base));
	const files = all.filter(
		(file) => reached.has(file) || alwaysRuns(file, readFileSync(file, "utf8")),
	);
	console.error(`${files.length} of ${all.length} test files.`);
	process.stdout.write(files.map((file) => `${file}\n`).join(""));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
