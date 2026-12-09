/**
 * A test gate for a suite that is not green yet:
 *
 *   vitest run --reporter=json --outputFile=vitest.json
 *   node --import tsx scripts/test-ratchet.ts vitest.json tests/known-failing.txt [new-failures.txt]
 *
 * The optional third file receives the new failures, one per line, so a caller
 * can run just those again: a file that fails once and passes on the retry is flaky, not new.
 *
 * Fails when a test file fails that is not listed in the baseline, so nothing
 * new breaks while the listed files are repaired. Baseline files that pass now
 * are printed; delete them from the baseline so they cannot break again unseen.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { relative } from "node:path";
import { pathToFileURL } from "node:url";

type Report = {
	readonly testResults: readonly { name: string; status: string }[];
};

export function ratchet(
	report: Report,
	baseline: readonly string[],
	root: string,
): { newFailures: string[]; fixed: string[] } {
	const name = (file: string) =>
		file.startsWith(root) ? file.slice(root.length) : file;
	const failed = new Set(
		report.testResults
			.filter((result) => result.status === "failed")
			.map((result) => name(result.name)),
	);
	const seen = new Set(report.testResults.map((result) => name(result.name)));
	return {
		newFailures: [...failed].filter((file) => !baseline.includes(file)).sort(),
		fixed: baseline.filter((file) => seen.has(file) && !failed.has(file)),
	};
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const [reportFile, baselineFile, newFailuresFile] = process.argv.slice(2);
	if (!reportFile || !baselineFile) {
		console.error("usage: test-ratchet.ts <vitest.json> <baseline.txt>");
		process.exit(2);
	}
	const report = JSON.parse(readFileSync(reportFile, "utf8")) as Report;
	const baseline = readFileSync(baselineFile, "utf8")
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line && !line.startsWith("#"));
	const root = `${relative("/", process.cwd()) ? process.cwd() : ""}/`;
	const { newFailures, fixed } = ratchet(report, baseline, root);
	if (fixed.length)
		console.log(
			`Passing now; remove from ${baselineFile}:\n${fixed.map((file) => `  ${file}`).join("\n")}`,
		);
	if (newFailuresFile)
		writeFileSync(
			newFailuresFile,
			newFailures.map((file) => `${file}\n`).join(""),
		);
	if (newFailures.length) {
		console.error(
			`New failing test files (not in ${baselineFile}):\n${newFailures.map((file) => `  ${file}`).join("\n")}`,
		);
		process.exit(1);
	}
	console.log(
		`Test ratchet: no new failures (${baseline.length} known failing file(s)).`,
	);
}
