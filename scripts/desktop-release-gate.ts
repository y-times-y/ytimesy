// The desktop release gate (docs/quiet-failures.md, "Per release"; run by the
// Desktop workflow's promote step): refuses to promote a version whose errors
// per active user are clearly worse than those of the version the channel
// serves now, over the same window. The rule and its thresholds are in
// src/domain/desktop-release-health.ts (desktopReleaseGate).
//
//   node --import tsx scripts/desktop-release-gate.ts --version 0.3.0 --channel stable [--previous 0.2.0] [--hours 72] [--override]
//
// Environment: QUIET_FAILURES_SUMMARY_TOKEN (the summary token; the same one
// as the daily summary), QUIET_FAILURES_URL (default https://ytimesy.com),
// GH_TOKEN and GITHUB_REPOSITORY for reading the channel's feed when
// --previous is not given. Exit 1 refuses the promotion; --override promotes
// anyway and says so. The token is never printed.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
	type DesktopReleaseRow,
	desktopReleaseGate,
	desktopReleaseTable,
	feedVersion,
} from "../src/domain/desktop-release-health";

const { values } = parseArgs({
	options: {
		version: { type: "string" },
		channel: { type: "string", default: "stable" },
		previous: { type: "string" },
		hours: { type: "string", default: "72" },
		override: { type: "boolean", default: false },
	},
});

const say = (lines: readonly string[]) => {
	const text = lines.join("\n");
	console.log(text);
	if (process.env.GITHUB_STEP_SUMMARY)
		appendFileSync(
			process.env.GITHUB_STEP_SUMMARY,
			`### Release gate\n\n${text}\n\n`,
		);
};
const refuse = (lines: string[]) => {
	if (values.override) {
		say([...lines, "Overridden by hand (override = true): promoting anyway."]);
		process.exit(0);
	}
	say([
		...lines,
		"Not promoted. Fix that, or run promote again with override = true.",
	]);
	process.exit(1);
};

const version = values.version?.trim() ?? "";
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version))
	refuse([`Give the version to promote, like 0.3.0 (got "${version}").`]);
const channel = values.channel === "beta" ? "beta" : "stable";
const hours = Math.min(72, Math.max(1, Number(values.hours) || 72));

/** The version the channel's feed serves now (its latest-mac.yml), or null. */
function servedVersion(): string | null {
	try {
		const yml = execFileSync(
			"gh",
			[
				"release",
				"download",
				`desktop-${channel}`,
				"--pattern",
				"latest-mac.yml",
				"--output",
				"-",
				...(process.env.GITHUB_REPOSITORY
					? ["--repo", process.env.GITHUB_REPOSITORY]
					: []),
			],
			{ encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
		);
		return feedVersion(yml);
	} catch {
		return null;
	}
}

const token = process.env.QUIET_FAILURES_SUMMARY_TOKEN;
if (!token)
	refuse([
		"QUIET_FAILURES_SUMMARY_TOKEN is not set, so the per-release health cannot be read (docs/quiet-failures.md, Setup).",
	]);
const base = process.env.QUIET_FAILURES_URL || "https://ytimesy.com";
const response = await fetch(
	new URL(`/api/quiet-failures?view=releases&hours=${hours}`, base),
	{ headers: { authorization: `Bearer ${token}` } },
).catch(() => null);
if (!response?.ok)
	refuse([
		`The per-release health could not be read (${response ? `the route answered ${response.status}` : "no answer"}). A 404 means the server has no QUIET_FAILURES_SUMMARY_TOKEN_SHA256 or it does not match the token.`,
	]);
const { releases } = (await (response as Response).json()) as {
	releases: DesktopReleaseRow[];
};
const previous = values.previous?.trim() || servedVersion();
const decision = desktopReleaseGate({
	candidate: version,
	previous,
	rows: releases,
	override: values.override,
	hours,
});
say([
	`Promote ${version} to ${channel} (now serving ${previous ?? "nothing"}): ${decision.verdict}.`,
	...decision.lines,
	"",
	desktopReleaseTable(releases),
]);
if (decision.verdict === "inconclusive")
	console.log(
		`::warning title=Release gate inconclusive::${decision.lines.at(-1) ?? ""}`,
	);
process.exit(decision.exitCode);
