/**
 * A test gate for a suite that is not green yet:
 *
 *   vitest run --reporter=json --outputFile=vitest.json
 *   node --import tsx scripts/test-ratchet.ts vitest.json tests/known-failing.txt [new-failures.txt]
 *
 * The optional third file receives the files of the new failures, so a caller
 * can run just those again: a file that fails once and passes on the retry is flaky, not new.
 *
 * The baseline names single tests, `<file> > <test's full name>`, so another test
 * breaking in the same file is still caught. A line with only a file is one that
 * fails to load. Fails on anything else; baseline lines that pass now are
 * printed: delete them so they cannot break again unseen.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { relative } from "node:path";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";

type Report = {
	readonly testResults: readonly {
		name: string;
		status: string;
		message?: string;
		assertionResults?: readonly {
			fullName: string;
			status: string;
			failureMessages?: readonly string[];
		}[];
	}[];
};

/** The first line of a failure, without the terminal's colours. */
function reason(message: string | undefined) {
	return stripVTControlCharacters(message ?? "")
		.trim()
		.split("\n", 1)[0]
		?.slice(0, 300);
}

/** A line of the baseline: a test's name can hold line breaks. */
export function failureLine(file: string, test: string | null) {
	return test === null ? file : `${file} > ${test.replace(/\s+/g, " ").trim()}`;
}

export function ratchet(
	report: Report,
	baseline: readonly string[],
	root: string,
): {
	newFailures: string[];
	newFailureFiles: string[];
	fixed: string[];
	reasons: Record<string, string>;
} {
	const known = new Set(baseline);
	const failed = new Map<string, string>();
	const passed = new Set<string>();
	const why = new Map<string, string | undefined>();
	for (const result of report.testResults) {
		const file = result.name.startsWith(root)
			? result.name.slice(root.length)
			: result.name;
		const tests = result.assertionResults ?? [];
		const broken = tests.filter((test) => test.status === "failed");
		for (const test of broken) {
			const line = failureLine(file, test.fullName);
			failed.set(line, file);
			why.set(line, reason(test.failureMessages?.[0]));
		}
		for (const test of tests)
			if (test.status === "passed")
				passed.add(failureLine(file, test.fullName));
		// It failed outside its tests: an import, a hook.
		if (result.status === "failed" && !broken.length) {
			failed.set(file, file);
			why.set(file, reason(result.message));
		}
		if (result.status === "passed") passed.add(file);
	}
	const newFailures = [...failed.keys()].filter((line) => !known.has(line));
	return {
		newFailures: newFailures.sort(),
		newFailureFiles: [
			...new Set(newFailures.map((line) => failed.get(line) as string)),
		].sort(),
		fixed: baseline.filter((line) => passed.has(line) && !failed.has(line)),
		reasons: Object.fromEntries(
			newFailures.flatMap((line) => {
				const text = why.get(line);
				return text ? [[line, text]] : [];
			}),
		),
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
	const { newFailures, newFailureFiles, fixed, reasons } = ratchet(
		report,
		baseline,
		root,
	);
	if (fixed.length)
		console.log(
			`Passing now; remove from ${baselineFile}:\n${fixed.map((file) => `  ${file}`).join("\n")}`,
		);
	if (newFailuresFile)
		writeFileSync(
			newFailuresFile,
			newFailureFiles.map((file) => `${file}\n`).join(""),
		);
	if (newFailures.length) {
		console.error(
			`New failing tests (not in ${baselineFile}):\n${newFailures.map((line) => `  ${line}${reasons[line] ? `\n    ${reasons[line]}` : ""}`).join("\n")}`,
		);
		process.exit(1);
	}
	console.log(
		`Test ratchet: no new failures (${baseline.length} known failing test(s)).`,
	);
}
