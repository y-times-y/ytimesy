// The daily quiet-failure summary (docs/quiet-failures.md): reads the last
// 24 hours from the app's summary route and posts it to the open GitHub issue
// labelled `quiet-failures` (made on the first run), as a comment, and keeps
// the issue's body on the latest table.
//
//   node --import tsx scripts/quiet-failures-summary.ts [--dry-run] [--hours 24]
//
// Environment: QUIET_FAILURES_SUMMARY_TOKEN (the summary token; its SHA-256 is
// the server's QUIET_FAILURES_SUMMARY_TOKEN_SHA256), QUIET_FAILURES_URL (the
// app, default https://ytimesy.com), GH_TOKEN and GITHUB_REPOSITORY for `gh`.
// The token is never printed.
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import {
	type DesktopReleaseRow,
	desktopReleaseTable,
} from "../src/domain/desktop-release-health";
import {
	type QuietFailureSummaryRow,
	quietFailureSummaryComment,
	quietFailureSummaryRows,
} from "../src/domain/quiet-failure";

const LABEL = "quiet-failures";
const TITLE = "Quiet failures: daily summary";

const { values } = parseArgs({
	options: {
		"dry-run": { type: "boolean", default: false },
		hours: { type: "string", default: "24" },
	},
});

const token = process.env.QUIET_FAILURES_SUMMARY_TOKEN;
if (!token) {
	console.error(
		"QUIET_FAILURES_SUMMARY_TOKEN is not set: no summary (docs/quiet-failures.md, Setup).",
	);
	process.exit(values["dry-run"] ? 0 : 1);
}
const base = process.env.QUIET_FAILURES_URL || "https://ytimesy.com";
const hours = Math.min(72, Math.max(1, Number(values.hours) || 24));

const response = await fetch(
	new URL(`/api/quiet-failures?hours=${hours}`, base),
	{ headers: { authorization: `Bearer ${token}` } },
);
if (!response.ok) {
	console.error(
		`The summary route answered ${response.status}. A 404 means the server has no QUIET_FAILURES_SUMMARY_TOKEN_SHA256 or it does not match the token.`,
	);
	process.exit(1);
}
const { rows } = (await response.json()) as { rows: QuietFailureSummaryRow[] };
// The desktop's health per release: errors per active user, by version and kind.
const releasesResponse = await fetch(
	new URL(`/api/quiet-failures?view=releases&hours=${hours}`, base),
	{ headers: { authorization: `Bearer ${token}` } },
);
const releases = releasesResponse.ok
	? ((await releasesResponse.json()) as { releases: DesktopReleaseRow[] })
			.releases
	: null;
const releaseSection = `\n\n### Desktop releases (errors per active user)\n\n${
	releases
		? desktopReleaseTable(releases)
		: `Not read (the route answered ${releasesResponse.status}).`
}`;
const comment = `${quietFailureSummaryComment(rows, hours)}${releaseSection}`;

if (values["dry-run"]) {
	console.log(comment);
	process.exit(0);
}

const gh = (args: string[], input?: string) =>
	execFileSync("gh", args, {
		encoding: "utf8",
		input,
		stdio: [input === undefined ? "ignore" : "pipe", "pipe", "inherit"],
	}).trim();

// The label first: `gh issue create --label` fails when it does not exist.
gh([
	"label",
	"create",
	LABEL,
	"--color",
	"B60205",
	"--description",
	"Actions that had no effect, reported by the app",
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
const body = `What the app reported in the last ${hours} hours, by kind and build (updated daily by .github/workflows/quiet-failures-summary.yml; docs/quiet-failures.md).\n\n${quietFailureSummaryRows(rows)}${releaseSection}`;
let issue = open[0]?.number;
if (issue === undefined) {
	const url = gh(
		["issue", "create", "--title", TITLE, "--label", LABEL, "--body-file", "-"],
		body,
	);
	issue = Number(url.split("/").pop());
} else gh(["issue", "edit", String(issue), "--body-file", "-"], body);
gh(["issue", "comment", String(issue), "--body-file", "-"], comment);
console.log(`Posted the summary to issue #${issue} (${rows.length} rows).`);
