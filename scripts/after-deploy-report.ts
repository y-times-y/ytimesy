/**
 * Opens an issue labelled `deploy-check` when the after-deploy check
 * (scripts/after-deploy-check.ts) rolled a deploy back, could not, could not
 * run, or passed only on its second run. A clean pass or a skip opens none.
 *
 *   node --import tsx scripts/after-deploy-report.ts after-deploy-result.json after-deploy-summary.md
 *
 * Uses the gh CLI with the workflow's GH_TOKEN (issues: write).
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

export const ISSUE_LABEL = "deploy-check";

/** The issue's title for a check's outcome, or null when no issue is wanted. */
export function issueTitle(
	result: { action: string; verified?: boolean | null; migrations?: string[] },
	build: string,
): string | null {
	switch (result.action) {
		case "rolled-back":
			return result.verified
				? `Deploy ${build} failed its after-deploy check and was rolled back`
				: `Deploy ${build} failed its after-deploy check; the rollback did NOT verify (act now)`;
		case "roll-back-impossible":
			return `Deploy ${build} failed its after-deploy check and could not be rolled back (act now)`;
		case "inconclusive":
			return `After-deploy check could not run for deploy ${build}`;
		case "pass-flaky":
			return `After-deploy check for deploy ${build} passed only on its second run`;
		default:
			return null;
	}
}

if (process.argv[1]?.endsWith("after-deploy-report.ts")) {
	const [resultFile, summaryFile] = process.argv.slice(2);
	if (!resultFile || !summaryFile) {
		console.error("Usage: after-deploy-report.ts <result.json> <summary.md>");
		process.exit(2);
	}
	const result = JSON.parse(readFileSync(resultFile, "utf8"));
	const summary = readFileSync(summaryFile, "utf8");
	const build = /Build ([^;\s]+);/.exec(summary)?.[1] ?? "unknown";
	const title = issueTitle(result, build);
	if (!title) {
		console.log(`No issue: the check's outcome is ${result.action}.`);
		process.exit(0);
	}
	const gh = (args: string[]) =>
		execFileSync("gh", args, {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "inherit"],
		});
	gh([
		"label",
		"create",
		ISSUE_LABEL,
		"--color",
		"B60205",
		"--description",
		"Opened by the after-deploy check",
		"--force",
	]);
	const url = gh([
		"issue",
		"create",
		"--title",
		title,
		"--label",
		ISSUE_LABEL,
		"--body",
		summary.slice(0, 60_000),
	]).trim();
	console.log(`Opened ${url}`);
}
