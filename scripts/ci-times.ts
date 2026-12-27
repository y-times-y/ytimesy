/**
 * Refreshes tests/slow-files.json, the seconds each slow test file takes on
 * CI, which split the shards (scripts/vitest-shards.ts):
 *
 *   pnpm ci:times [--runs 5]
 *
 * Reads the newest finished runs on main: the unit tests' reports (CI's
 * artifacts, kept 3 days) and the Linux journeys' logs (E2E). A file's time is
 * its median; one these runs did not run keeps the time it had. Needs `gh`.
 */
import { execFile } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const REPO = "y-times-y/ytimesy";
const FILE = new URL("../tests/slow-files.json", import.meta.url);
const ROOT = new URL("..", import.meta.url);
/** A unit test file quicker than this is not worth a line. */
const LISTED_FROM = 4;

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const JOURNEY =
	/[✓×]\s+(packages\/desktop\/e2e\/journeys\/[\w-]+\.e2e\.ts) > .*?\s(\d+)ms/g;

/** Seconds per journey file in one job's log (a file's tests added up). */
export function journeySeconds(log: string): Map<string, number> {
	const seconds = new Map<string, number>();
	for (const [, file = "", ms] of log.replace(ANSI, "").matchAll(JOURNEY))
		seconds.set(file, (seconds.get(file) ?? 0) + Number(ms) / 1000);
	return seconds;
}

type Report = {
	readonly testResults: readonly {
		name: string;
		startTime: number;
		endTime: number;
	}[];
};

/** Seconds per test file in one shard's vitest report. */
export function reportSeconds(report: Report): Map<string, number> {
	return new Map(
		report.testResults.map((file) => [
			// The runner's checkout: /home/runner/work/ytimesy/ytimesy/<file>.
			file.name.replace(/^.*\/ytimesy\/ytimesy\//, ""),
			(file.endTime - file.startTime) / 1000,
		]),
	);
}

/** The new list: medians of the samples, older times where there is none. */
export function mergeTimes(
	old: Record<string, number>,
	samples: readonly ReadonlyMap<string, number>[],
	exists: (file: string) => boolean,
): Record<string, number> {
	const seen = new Map<string, number[]>();
	for (const sample of samples)
		for (const [file, seconds] of sample)
			seen.set(file, [...(seen.get(file) ?? []), seconds]);
	const times = new Map(Object.entries(old));
	for (const [file, all] of seen) {
		const sorted = all.sort((a, b) => a - b);
		times.set(file, Math.round(sorted[Math.floor(sorted.length / 2)] ?? 0));
	}
	return Object.fromEntries(
		[...times]
			.filter(
				([file, seconds]) =>
					exists(file) && (file.endsWith(".e2e.ts") || seconds >= LISTED_FROM),
			)
			.sort(([a], [b]) => (a < b ? -1 : 1)),
	);
}

const run = promisify(execFile);
const gh = async (...args: string[]) =>
	(await run("gh", args, { maxBuffer: 256 << 20 })).stdout;

async function newestRuns(workflow: string, count: number): Promise<string[]> {
	const ids = await gh(
		"api",
		`repos/${REPO}/actions/workflows/${workflow}/runs?branch=main&status=completed&per_page=60`,
		"--jq",
		'.workflow_runs[] | select(.conclusion != "cancelled") | .id',
	);
	return ids.split("\n").filter(Boolean).slice(0, count);
}

async function journeySamples(count: number) {
	const jobs = await Promise.all(
		(await newestRuns("e2e.yml", count)).map((id) =>
			gh(
				"api",
				`repos/${REPO}/actions/runs/${id}/jobs?per_page=100`,
				"--jq",
				'.jobs[] | select((.name | startswith("linux / journeys")) and .conclusion == "success") | .id',
			),
		),
	);
	return Promise.all(
		jobs
			.flatMap((list) => list.split("\n").filter(Boolean))
			.map(async (id) =>
				journeySeconds(
					await gh("api", `repos/${REPO}/actions/jobs/${id}/logs`),
				),
			),
	);
}

async function unitSamples(count: number, dir: string) {
	const samples = await Promise.all(
		(await newestRuns("ci.yml", count)).map(async (id) => {
			const out = join(dir, id);
			try {
				await gh(
					...["run", "download", id, "--repo", REPO],
					...["--pattern", "vitest-*", "--dir", out],
				);
			} catch {
				return []; // Its reports are gone already.
			}
			return readdirSync(out, { recursive: true, encoding: "utf8" })
				.filter((file) => file.endsWith(".json"))
				.map((file) =>
					reportSeconds(JSON.parse(readFileSync(join(out, file), "utf8"))),
				);
		}),
	);
	return samples.flat();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const at = process.argv.indexOf("--runs");
	const count = at === -1 ? 5 : Number(process.argv[at + 1]);
	const dir = mkdtempSync(join(tmpdir(), "ytimesy-ci-times-"));
	try {
		const [journeys, units] = await Promise.all([
			journeySamples(count),
			unitSamples(count, dir),
		]);
		if (!journeys.length || !units.length)
			throw new Error("No finished run with times was found; nothing written.");
		const old = JSON.parse(readFileSync(FILE, "utf8"));
		const times = mergeTimes(old, [...journeys, ...units], (file) =>
			existsSync(new URL(file, ROOT)),
		);
		writeFileSync(FILE, `${JSON.stringify(times, null, "\t")}\n`);
		console.log(
			`${Object.keys(times).length} files from ${journeys.length} journey jobs and ${units.length} unit test shards.`,
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
