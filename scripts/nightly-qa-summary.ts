// The nightly QA's morning comment (docs/nightly-qa.md), posted by
// .github/workflows/nightly-qa.yml as one comment on the open issue labelled
// `nightly-qa` (made on the first run): the suite's result, the agent's own
// summary ($NIGHTLY_DIR/summary.md) or why it did not run, and the draft PRs
// labelled `nightly-qa` opened in the last 4 hours.
//
// Environment: NIGHTLY_DIR, SUITE, AGENT, REASON, RUN_URL; GH_TOKEN and
// GITHUB_REPOSITORY for `gh`. --dry-run prints the comment.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	nightlyQaComment,
	suiteCounts,
} from "../src/domain/nightly-qa-summary";

const LABEL = "nightly-qa";
const TITLE = "Nightly QA";
const dryRun = process.argv.includes("--dry-run");
const dir = process.env.NIGHTLY_DIR ?? "";

const readText = (file: string) => {
	try {
		return dir ? readFileSync(join(dir, file), "utf8") : "";
	} catch {
		return "";
	}
};

/** Each group's log (e2e-mac.yml), colours out. */
const suiteLogs = () => {
	const colour = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
	const files = dir && existsSync(dir) ? readdirSync(dir) : [];
	return files
		.filter((file) => /^suite-\d+\.log$/.test(file))
		.map((file) => readText(file).replace(colour, ""));
};

const gh = (args: string[], input?: string) =>
	execFileSync("gh", args, {
		encoding: "utf8",
		input,
		stdio: [input === undefined ? "ignore" : "pipe", "pipe", "inherit"],
	}).trim();

let pulls: { number: number; title: string; url: string; createdAt: string }[] =
	[];
try {
	pulls = (
		JSON.parse(
			gh([
				"pr",
				"list",
				"--label",
				LABEL,
				"--state",
				"open",
				"--json",
				"number,title,url,createdAt",
				"--limit",
				"20",
			]),
		) as typeof pulls
	).filter((pull) => Date.now() - Date.parse(pull.createdAt) < 4 * 3_600_000);
} catch {
	// No list: the comment still says how the night went.
}

const comment = nightlyQaComment({
	now: Date.now(),
	suite: process.env.SUITE ?? "",
	counts: suiteCounts(suiteLogs()),
	agent: process.env.AGENT || "skipped",
	reason: process.env.REASON ?? "",
	summary: readText("summary.md"),
	pulls,
	runUrl: process.env.RUN_URL ?? "",
});

if (dryRun) {
	console.log(comment);
	process.exit(0);
}

gh([
	"label",
	"create",
	LABEL,
	"--color",
	"5319E7",
	"--description",
	"Found by the nightly QA run",
	"--force",
]);
const open = JSON.parse(
	gh([
		"issue",
		"list",
		"--label",
		LABEL,
		"--state",
		"open",
		"--json",
		"number",
		"--limit",
		"1",
	]),
) as { number: number }[];
let issue = open[0]?.number;
if (issue === undefined) {
	const url = gh(
		["issue", "create", "--title", TITLE, "--label", LABEL, "--body-file", "-"],
		"One comment per night from .github/workflows/nightly-qa.yml (docs/nightly-qa.md): the journey suite, what the agent tried, and the draft PRs it opened.",
	);
	issue = Number(url.split("/").pop());
}
gh(["issue", "comment", String(issue), "--body-file", "-"], comment);
console.log(`Posted the morning summary to issue #${issue}.`);
