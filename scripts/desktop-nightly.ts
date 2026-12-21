/**
 * The Beta nightly's decisions (docs/desktop-release.md, "Beta nightly"):
 * which version to stamp, whether the gates allow a build, and which old
 * installers to drop from the nightly feed. Used by
 * .github/workflows/desktop-beta-nightly.yml:
 *
 *   node --import tsx scripts/desktop-nightly.ts plan     # prints the decision, writes GITHUB_OUTPUT
 *   node --import tsx scripts/desktop-nightly.ts prune    # drops old installers from the nightly feed
 *
 * `plan` only reads (git, the GitHub API). Nothing here signs, uploads or
 * publishes; the workflow's publish job does that, and only to the feed
 * release named below.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
	type CheckRun,
	ciVerdict,
	isNewerVersion,
	versionFromTag,
} from "./release-preflight";

/** The one release the nightly publishes to. Never desktop-stable or desktop-beta. */
export const NIGHTLY_FEED = "desktop-beta-nightly";

/** How many nightly versions' files the feed keeps (promoted ones always stay). */
export const KEEP_VERSIONS = 10;

/** The newest version among the `desktop-v<version>` tags. */
export function newestReleasedVersion(tags: readonly string[]): string | null {
	return tags
		.map((tag) => versionFromTag(tag, "desktop-v"))
		.filter((version): version is string => version !== null)
		.reduce<string | null>(
			(best, version) => (isNewerVersion(version, best) ? version : best),
			null,
		);
}

/**
 * The version a nightly build is stamped with. It extends the newest released
 * version, so by semver order it is:
 *   newer than that release and every nightly before it (the run number grows),
 *   older than the next beta (0.2.0-beta.10 > 0.2.0-beta.9.nightly.412.g1a2b3c4,
 *   the numbers decide before the longer list does),
 *   older than the next stable (a version with no suffix beats any suffix).
 * After a stable release (0.2.0) the nightly is for the next minor, 0.3.0-beta.0.
 * The sha gets a `g` so it is never read as a number (`0123456` is not valid
 * semver as a number).
 */
export function nightlyVersion(input: {
	readonly newestReleased: string | null;
	readonly run: number;
	readonly sha: string;
}): string {
	const short = input.sha.slice(0, 7).toLowerCase();
	if (!/^[0-9a-f]{7}$/.test(short))
		throw new Error(`Bad commit "${input.sha}".`);
	if (!Number.isInteger(input.run) || input.run < 1)
		throw new Error(`Bad run number "${input.run}".`);
	const released = input.newestReleased ?? "0.1.0";
	const [core = "", pre] = released.split(/-(.*)/s, 2);
	const [major = "0", minor = "0"] = core.split(".");
	const base =
		pre === undefined ? `${major}.${Number(minor) + 1}.0-beta.0` : released;
	return `${base}.nightly.${input.run}.g${short}`;
}

export type WorkflowRun = {
	readonly head_sha: string;
	readonly status: string;
	readonly conclusion: string | null;
	readonly event: string;
	readonly created_at: string;
};

/** The paths e2e.yml's push trigger reacts to (a push touching none starts no run). */
export const E2E_PATHS =
	/^(src\/|packages\/desktop\/|scripts\/ademark\/|scripts\/rehearsal\/|supabase\/migrations\/|package\.json$|pnpm-lock\.yaml$|\.github\/workflows\/e2e\.yml$|\.github\/workflows\/e2e-linux\.yml$)/;

export type Gate = { ok: true; detail: string } | { ok: false; detail: string };

/**
 * The E2E gate: the newest finished E2E run on main (a push or the daily run;
 * cancelled ones were replaced by a newer commit and say nothing) must have
 * passed. A run on an older commit counts only when nothing since touched a
 * path that starts E2E, because then the build is those same journeys' sources.
 */
export function e2eGate(input: {
	readonly runs: readonly WorkflowRun[];
	readonly buildSha: string;
	readonly changedSince: (sha: string) => readonly string[];
}): Gate {
	const finished = input.runs
		.filter(
			(run) =>
				(run.event === "push" || run.event === "schedule") &&
				run.status === "completed" &&
				run.conclusion !== "cancelled" &&
				run.conclusion !== "skipped",
		)
		.sort((a, b) => b.created_at.localeCompare(a.created_at));
	const newest = finished[0];
	if (!newest) return { ok: false, detail: "No finished E2E run on main." };
	if (newest.conclusion !== "success")
		return {
			ok: false,
			detail: `The newest E2E run on main (${newest.head_sha.slice(0, 7)}) ended "${newest.conclusion}".`,
		};
	if (newest.head_sha !== input.buildSha) {
		const touched = input
			.changedSince(newest.head_sha)
			.filter((file) => E2E_PATHS.test(file));
		if (touched.length > 0)
			return {
				ok: false,
				detail: `The last green E2E run is on ${newest.head_sha.slice(0, 7)}; ${touched.length} file(s) that start E2E changed since (${touched[0]}).`,
			};
	}
	return {
		ok: true,
		detail: `E2E green on ${newest.head_sha.slice(0, 7)}.`,
	};
}

export type Plan = {
	readonly build: boolean;
	readonly version: string;
	readonly sha: string;
	readonly reason: string;
	readonly e2eRun: string;
};

export function decide(input: {
	readonly onMain: boolean;
	readonly ci: ReturnType<typeof ciVerdict>;
	readonly e2e: Gate & { runId?: string };
	readonly force: boolean;
	readonly lastBuiltSha: string | null;
	readonly sha: string;
	readonly version: string;
}): { plan: Plan; problems: string[] } {
	const problems: string[] = [];
	if (!input.onMain)
		problems.push(
			"Run this workflow on main: nightly builds come from main only.",
		);
	if (input.ci.state !== "passed")
		problems.push(`CI check on ${input.sha.slice(0, 7)}: ${input.ci.detail}`);
	if (!input.e2e.ok && !input.force)
		problems.push(`${input.e2e.detail} Pass force to build anyway.`);
	const moved = input.lastBuiltSha !== input.sha;
	const build = problems.length === 0 && (moved || input.force);
	const reason = problems.length
		? problems.join(" ")
		: !moved && !input.force
			? `main has not moved since the last nightly (${input.sha.slice(0, 7)}).`
			: input.e2e.ok
				? input.e2e.detail
				: `E2E gate overridden by force (${input.e2e.detail})`;
	return {
		plan: {
			build,
			version: input.version,
			sha: input.sha,
			reason,
			e2eRun: input.e2e.runId ?? "none",
		},
		problems,
	};
}

/** The version a nightly asset belongs to, or null (the feed's own files). */
export function assetVersion(name: string): string | null {
	return (
		name.match(
			/^ytimesy-(.+?)-mac-universal\.(?:dmg|zip)(?:\.blockmap)?$/,
		)?.[1] ??
		name.match(/^nightly-(.+)\.latest-mac\.yml$/)?.[1] ??
		null
	);
}

/**
 * The assets to delete from the nightly feed: every file of a version beyond
 * the newest `keep`, except versions a channel feed still names (they were
 * promoted, and their URLs point here).
 */
export function assetsToPrune(
	names: readonly string[],
	keep: number,
	protectedVersions: readonly string[],
): string[] {
	const versions = [
		...new Set(names.map(assetVersion).filter((v): v is string => v !== null)),
	].sort((a, b) => (isNewerVersion(a, b) ? -1 : isNewerVersion(b, a) ? 1 : 0));
	const dropped = new Set(
		versions
			.slice(keep)
			.filter((version) => !protectedVersions.includes(version)),
	);
	return names.filter((name) => dropped.has(assetVersion(name) ?? ""));
}

// ---- the commands ------------------------------------------------------------

function run(command: string, args: readonly string[]): string {
	return execFileSync(command, args, {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();
}
function tryRun(command: string, args: readonly string[]): string | null {
	try {
		return run(command, args);
	} catch {
		return null;
	}
}
function setOutput(name: string, value: string) {
	if (process.env.GITHUB_OUTPUT)
		appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}
function feedVersionOf(channel: string): string | null {
	const repository = process.env.GITHUB_REPOSITORY ?? "";
	const text = tryRun("gh", [
		"release",
		"download",
		`desktop-${channel}`,
		"--repo",
		repository,
		"--pattern",
		"latest-mac.yml",
		"--output",
		"-",
	]);
	return text?.match(/^version:\s*['"]?([^\s'"]+)/m)?.[1] ?? null;
}

async function plan() {
	const repository = process.env.GITHUB_REPOSITORY ?? "";
	const sha = process.env.GITHUB_SHA ?? run("git", ["rev-parse", "HEAD"]);
	const force = process.env.NIGHTLY_FORCE === "true";
	const runNumber = Number(process.env.GITHUB_RUN_NUMBER ?? "1");
	const tags = run("git", ["tag", "--list", "desktop-v*"]).split("\n");
	const version = nightlyVersion({
		newestReleased: newestReleasedVersion(tags),
		run: runNumber,
		sha,
	});
	const checks = JSON.parse(
		run("gh", [
			"api",
			`repos/${repository}/commits/${sha}/check-runs?per_page=100`,
			"--jq",
			".check_runs",
		]),
	) as CheckRun[];
	const ci = ciVerdict(checks, "check");
	const runs = JSON.parse(
		run("gh", [
			"api",
			`repos/${repository}/actions/workflows/e2e.yml/runs?branch=main&per_page=30`,
			"--jq",
			".workflow_runs",
		]),
	) as (WorkflowRun & { id: number })[];
	const e2e = e2eGate({
		runs,
		buildSha: sha,
		changedSince: (from) =>
			(tryRun("git", ["diff", "--name-only", `${from}..${sha}`]) ?? "")
				.split("\n")
				.filter(Boolean),
	});
	const newestRun = runs
		.filter(
			(r) =>
				r.status === "completed" &&
				r.conclusion === "success" &&
				(r.event === "push" || r.event === "schedule"),
		)
		.sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
	const notes = tryRun("gh", [
		"release",
		"view",
		NIGHTLY_FEED,
		"--repo",
		repository,
		"--json",
		"body",
		"--jq",
		".body",
	]);
	const lastBuiltSha = notes?.match(/^Commit: ([0-9a-f]{40})$/m)?.[1] ?? null;
	const { plan: decision, problems } = decide({
		onMain: process.env.GITHUB_REF === "refs/heads/main",
		ci,
		e2e: { ...e2e, runId: newestRun ? String(newestRun.id) : undefined },
		force,
		lastBuiltSha,
		sha,
		version,
	});
	console.log(
		JSON.stringify(
			{
				...decision,
				feed: NIGHTLY_FEED,
				force,
				ci: ci.state,
				e2e: e2e.detail,
				lastBuiltSha,
			},
			null,
			2,
		),
	);
	for (const [key, value] of Object.entries(decision))
		setOutput(key, String(value));
	setOutput("feed", NIGHTLY_FEED);
	if (problems.length) {
		console.error(`Not building:\n- ${problems.join("\n- ")}`);
		process.exit(1);
	}
}

async function prune() {
	const repository = process.env.GITHUB_REPOSITORY ?? "";
	const names = run("gh", [
		"release",
		"view",
		NIGHTLY_FEED,
		"--repo",
		repository,
		"--json",
		"assets",
		"--jq",
		".assets[].name",
	])
		.split("\n")
		.filter(Boolean);
	const protectedVersions = ["stable", "beta"]
		.map(feedVersionOf)
		.filter((v): v is string => v !== null);
	const drop = assetsToPrune(names, KEEP_VERSIONS, protectedVersions);
	for (const name of drop)
		run("gh", [
			"release",
			"delete-asset",
			NIGHTLY_FEED,
			name,
			"--repo",
			repository,
			"--yes",
		]);
	console.log(
		`Dropped ${drop.length} old file(s); kept the newest ${KEEP_VERSIONS} versions and ${protectedVersions.join(", ") || "no promoted version"}.`,
	);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const command = process.argv[2];
	if (command === "plan") await plan();
	else if (command === "prune") await prune();
	else {
		console.error("usage: desktop-nightly.ts plan|prune");
		process.exit(2);
	}
}
