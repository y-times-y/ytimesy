/**
 * Joins the JSON reports of a test suite run in shards (vitest --shard) into
 * one report of the shape scripts/test-ratchet.ts reads:
 *
 *   node --import tsx scripts/merge-vitest-reports.ts <out.json> <shard.json>...
 *
 * A shard whose report is missing or unreadable fails the join: a crashed
 * shard must never look like "no failures".
 */
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

type Report = {
	readonly testResults: readonly { name: string; status: string }[];
};

export function mergeReports(reports: readonly Report[]): Report {
	return { testResults: reports.flatMap((report) => report.testResults) };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const [out, ...inputs] = process.argv.slice(2);
	if (!out || inputs.length === 0) {
		console.error("usage: merge-vitest-reports.ts <out.json> <shard.json>...");
		process.exit(2);
	}
	const reports = inputs.map((file) => {
		const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<Report>;
		if (!Array.isArray(parsed.testResults))
			throw new Error(`${file} is not a test report.`);
		return parsed as Report;
	});
	const merged = mergeReports(reports);
	writeFileSync(out, JSON.stringify(merged));
	console.log(
		`Joined ${inputs.length} shard report(s): ${merged.testResults.length} test file(s).`,
	);
}
