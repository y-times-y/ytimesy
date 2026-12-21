/**
 * The flake ledger: how every journey and shard did over the last N finished
 * runs of the E2E workflow.
 *   pnpm ci:ledger [--runs 30] [--branch main] [--markdown]
 * Prints a table (or Markdown), writes .ci-ledger.json (gitignored) and, when
 * GITHUB_STEP_SUMMARY is set, appends the Markdown there. Needs only `gh auth`
 * (or GITHUB_TOKEN). Per-job results are cached in .ci-ledger-cache/ so a
 * second run only fetches new jobs. `--this-run <run id>` instead reports the
 * advisory journeys that failed in that run (the e2e-advisory job), each with
 * its ledger line, and always exits 0. Rules for using it: docs/releases.md.
 */
import { execFile } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { promisify } from "node:util";
import {
	advisoryReport,
	buildLedger,
	type JourneyResult,
	type LedgerJob,
	type LedgerRun,
	parseJobLog,
	renderMarkdown,
	renderText,
	setOf,
} from "./ci-ledger-lib";

const REPO = "y-times-y/ytimesy";
const CACHE = ".ci-ledger-cache";
const run = promisify(execFile);

const args = process.argv.slice(2);
const opt = (name: string, fallback: string) => {
	const i = args.indexOf(`--${name}`);
	return i >= 0 ? (args[i + 1] ?? fallback) : fallback;
};
const wantRuns = Number(opt("runs", "30"));
const branch = opt("branch", "main");

const gh = async (...a: string[]) =>
	(await run("gh", a, { encoding: "utf8", maxBuffer: 256 << 20 })).stdout;

async function pool<T, R>(
	items: T[],
	n: number,
	fn: (t: T) => Promise<R>,
): Promise<R[]> {
	const out: R[] = new Array(items.length);
	let next = 0;
	await Promise.all(
		Array.from({ length: n }, async () => {
			while (next < items.length) {
				const i = next++;
				out[i] = await fn(items[i]);
			}
		}),
	);
	return out;
}

async function jobResults(jobId: number): Promise<JourneyResult[]> {
	const file = `${CACHE}/${jobId}.json`;
	if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
	const path = `repos/${REPO}/actions/jobs/${jobId}/logs`;
	// A newer gh refuses a log with colour codes unless told to print it.
	const log = await gh("api", path).catch((e: unknown) =>
		/escape sequences/.test(String(e))
			? gh("api", "--allow-escape-sequences", path)
			: Promise.reject(e),
	);
	const results = parseJobLog(log);
	mkdirSync(CACHE, { recursive: true });
	writeFileSync(file, JSON.stringify(results));
	return results;
}

async function history(skip: number | null): Promise<LedgerRun[]> {
	// Over-fetch: cancelled runs (a newer push superseded them) are not finished results.
	const listed = JSON.parse(
		await gh(
			"run",
			"list",
			"--repo",
			REPO,
			"--workflow",
			"e2e.yml",
			"--branch",
			branch,
			"--status",
			"completed",
			"--limit",
			String(wantRuns * 3),
			"--json",
			"databaseId,conclusion,headSha,createdAt",
		),
	) as {
		databaseId: number;
		conclusion: string;
		headSha: string;
		createdAt: string;
	}[];
	const finished = listed
		.filter(
			(r) =>
				(r.conclusion === "success" || r.conclusion === "failure") &&
				r.databaseId !== skip,
		)
		.slice(0, wantRuns);
	return pool(finished, 4, async (r) => {
		const { jobs } = JSON.parse(
			await gh(
				"api",
				`repos/${REPO}/actions/runs/${r.databaseId}/jobs?per_page=100`,
			),
		) as { jobs: { id: number; name: string; conclusion: string | null }[] };
		const wanted = jobs.filter(
			(j) =>
				/journeys \(\d+\)$/.test(j.name) &&
				(j.conclusion === "success" || j.conclusion === "failure"),
		);
		const ledgerJobs: LedgerJob[] = await pool(wanted, 4, async (j) => ({
			jobId: j.id,
			name: j.name,
			conclusion: j.conclusion as "success" | "failure",
			results: await jobResults(j.id),
		}));
		return {
			runId: r.databaseId,
			sha: r.headSha,
			createdAt: r.createdAt,
			jobs: ledgerJobs,
		};
	});
}

async function thisRun(id: string) {
	const { jobs } = JSON.parse(
		await gh("api", `repos/${REPO}/actions/runs/${id}/jobs?per_page=100`),
	) as { jobs: { id: number; name: string; conclusion: string | null }[] };
	const advisory = jobs.filter(
		(j) =>
			/journeys \(\d+\)$/.test(j.name) &&
			["mac", "linux-advisory"].includes(setOf(j.name)) &&
			(j.conclusion === "success" || j.conclusion === "failure"),
	);
	const ledgerJobs: LedgerJob[] = await pool(advisory, 4, async (j) => ({
		jobId: j.id,
		name: j.name,
		conclusion: j.conclusion as "success" | "failure",
		results: await jobResults(j.id),
	}));
	const ledger = buildLedger(await history(Number(id)));
	const report = advisoryReport(ledgerJobs, ledger);
	console.log(report.text);
	for (const f of report.failures)
		console.log(
			`::warning title=ADVISORY: not blocking::${f.journey} (${f.platform}) failed. ${f.ledger}`,
		);
	if (process.env.GITHUB_STEP_SUMMARY)
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report.markdown}\n`);
}

async function main() {
	const id = opt("this-run", "");
	// The advisory report never fails a run: if it cannot read the logs it says so.
	if (id)
		return thisRun(id).catch((e: unknown) => {
			console.log(
				`Advisory report unavailable: ${e instanceof Error ? e.message : e}`,
			);
		});
	const runs = await history(null);
	const ledger = buildLedger(runs);
	writeFileSync(".ci-ledger.json", `${JSON.stringify(ledger, null, 2)}\n`);
	const markdown = renderMarkdown(ledger);
	console.log(args.includes("--markdown") ? markdown : renderText(ledger));
	if (process.env.GITHUB_STEP_SUMMARY)
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
}

main().catch((e) => {
	console.error(e instanceof Error ? e.message : e);
	process.exit(1);
});
