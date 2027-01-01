/**
 * The checks every release passes before anything is built, signed, published
 * or deployed (docs/releases.md):
 *
 *   node --import tsx scripts/release-preflight.ts web                       # a deploy of this commit
 *   node --import tsx scripts/release-preflight.ts desktop --tag desktop-v0.2.0-beta.5
 *   node --import tsx scripts/release-preflight.ts cli --tag cli-v0.1.3
 *
 * All three: the commit is on main and the CI workflow's `check` finished
 * green on it (a run still in progress is waited for). A web deploy and a
 * desktop release may also start on a pull request's green result when it
 * tested exactly these files.
 * Desktop and CLI also:
 * the tag names a real version, newer than the last published one; the CLI's
 * package.json says the same version; the desktop changelog has its section.
 * Reads only (git, the GitHub API, the npm registry); writes nothing.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export type CheckRun = {
	readonly name: string;
	readonly status: string;
	readonly conclusion: string | null;
	readonly started_at?: string | null;
};

export type CiVerdict =
	| { state: "passed" }
	| { state: "running" | "failed" | "missing"; detail: string };

/** What the named CI check says about a commit (its newest run decides). */
export function ciVerdict(runs: readonly CheckRun[], name: string): CiVerdict {
	const mine = runs
		.filter((run) => run.name === name)
		.sort((a, b) => (b.started_at ?? "").localeCompare(a.started_at ?? ""));
	const newest = mine[0];
	if (!newest)
		return {
			state: "missing",
			detail: `CI ("${name}") has not run on this commit.`,
		};
	if (newest.status !== "completed")
		return { state: "running", detail: `CI is ${newest.status}.` };
	if (newest.conclusion === "success") return { state: "passed" };
	return {
		state: "failed",
		detail: `CI finished with "${newest.conclusion ?? "no result"}" on this commit.`,
	};
}

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;

/** The version a release tag names (cli-v0.1.3 -> 0.1.3), or null. */
export function versionFromTag(tag: string, prefix: string): string | null {
	const name = tag.replace(/^refs\/tags\//, "");
	if (!name.startsWith(prefix)) return null;
	const version = name.slice(prefix.length);
	return VERSION.test(version) ? version : null;
}

function parts(version: string) {
	const [core = "", pre] = version.split(/-(.*)/s, 2);
	return {
		core: core.split(".").map(Number),
		pre: pre === undefined ? null : pre.split("."),
	};
}

/** Semver order; a pre-release comes before its release. Nothing published: newer. */
export function isNewerVersion(
	version: string,
	published: string | null,
): boolean {
	if (!published) return true;
	const a = parts(version);
	const b = parts(published);
	for (let at = 0; at < 3; at++) {
		const difference = (a.core[at] ?? 0) - (b.core[at] ?? 0);
		if (difference !== 0) return difference > 0;
	}
	if (a.pre === null || b.pre === null) return a.pre === null && b.pre !== null;
	for (let at = 0; at < Math.max(a.pre.length, b.pre.length); at++) {
		const left = a.pre[at];
		const right = b.pre[at];
		if (left === undefined || right === undefined)
			return right === undefined && left !== undefined;
		if (left === right) continue;
		const numeric = /^\d+$/.test(left) && /^\d+$/.test(right);
		return numeric ? Number(left) > Number(right) : left > right;
	}
	return false;
}

/** Whether the changelog has this exact version's section (## [x.y.z] ...). */
export function changelogHasVersion(
	changelog: string,
	version: string,
): boolean {
	return changelog
		.split("\n")
		.some((line) => line.startsWith(`## [${version}]`));
}

export function versionProblems(input: {
	readonly tagVersion: string;
	readonly packageVersion: string | null;
	readonly published: string | null;
}): string[] {
	const problems: string[] = [];
	if (
		input.packageVersion !== null &&
		input.packageVersion !== input.tagVersion
	)
		problems.push(
			`The tag names ${input.tagVersion} but package.json says ${input.packageVersion}. Set the version in a pull request first.`,
		);
	if (!isNewerVersion(input.tagVersion, input.published))
		problems.push(
			input.tagVersion === input.published
				? `${input.tagVersion} is already published. A published version is never replaced: release the next one.`
				: `${input.tagVersion} is older than the published ${input.published}.`,
		);
	return problems;
}

// ---- the command -------------------------------------------------------------

const CI_CHECK = "check";
const JOURNEYS_CHECK = "linux-journeys";

/**
 * Why the journeys stop a deploy, or null. Only a failure does: they take
 * half an hour on main, and a pull request ran the core ones already.
 */
export function journeysProblem(runs: readonly CheckRun[]): string | null {
	const verdict = ciVerdict(
		// Stopped before they answered: nothing failed.
		runs.filter(
			(run) => run.conclusion !== "cancelled" && run.conclusion !== "skipped",
		),
		JOURNEYS_CHECK,
	);
	return verdict.state === "failed"
		? "The Linux journeys failed on this commit (E2E workflow). Fix what they found, or run them again if a runner broke."
		: null;
}

/** The newest artifact ci.yml left for a tree of files, if any. */
type TestedTree = { readonly fork: boolean; readonly expired: boolean };

/**
 * Whether a pull request's run settles a deploy of the same files. "missing"
 * leaves the decision to main's own run; only the journeys' failure stops it.
 */
export function testedTreeVerdict(input: {
	readonly artifact: TestedTree | null;
	/** The check runs of the pull request's commit. */
	readonly checks: readonly CheckRun[];
	/** Its runs of the E2E workflow, newest first; none when no path matched. */
	readonly journeys: readonly {
		readonly status: string;
		readonly conclusion: string | null;
	}[];
}): CiVerdict {
	const missing = (detail: string): CiVerdict => ({ state: "missing", detail });
	if (!input.artifact || input.artifact.expired || input.artifact.fork)
		return missing("No pull request here tested exactly these files.");
	if (ciVerdict(input.checks, CI_CHECK).state !== "passed")
		return missing("The pull request that tested these files is not green.");
	const journeys = input.journeys[0];
	if (!journeys) return { state: "passed" };
	if (journeys.status !== "completed")
		return {
			state: "running",
			detail: `The pull request's journeys are ${journeys.status}.`,
		};
	if (journeys.conclusion === "success") return { state: "passed" };
	return journeys.conclusion === "failure"
		? {
				state: "failed",
				detail: "The pull request's journeys failed (E2E workflow).",
			}
		: missing("The pull request's journeys did not finish.");
}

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

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const api = <T>(path: string, jq: string): T =>
	JSON.parse(run("gh", ["api", path, "--jq", jq])) as T;

/** What a pull request's run says about this commit's files; main decides when GitHub does not say. */
function pullRequestVerdict(repository: string, sha: string): CiVerdict {
	try {
		return readPullRequestVerdict(repository, sha);
	} catch (error) {
		return {
			state: "missing",
			detail: `Could not read the pull request's result: ${error instanceof Error ? error.message.split("\n")[0] : error}`,
		};
	}
}

function readPullRequestVerdict(repository: string, sha: string): CiVerdict {
	const tree = run("git", ["rev-parse", `${sha}^{tree}`]);
	const [found] = api<
		{
			expired: boolean;
			created_at: string;
			workflow_run: {
				head_sha: string;
				head_repository_id: number;
				repository_id: number;
			};
		}[]
	>(
		`repos/${repository}/actions/artifacts?name=tested-tree-${tree}&per_page=100`,
		".artifacts",
	).sort((a, b) => b.created_at.localeCompare(a.created_at));
	if (!found)
		return testedTreeVerdict({ artifact: null, checks: [], journeys: [] });
	const head = found.workflow_run.head_sha;
	return testedTreeVerdict({
		artifact: {
			expired: found.expired,
			fork:
				found.workflow_run.head_repository_id !==
				found.workflow_run.repository_id,
		},
		checks: api(
			`repos/${repository}/commits/${head}/check-runs?per_page=100`,
			".check_runs",
		),
		journeys: api(
			`repos/${repository}/actions/workflows/e2e.yml/runs?head_sha=${head}&per_page=20`,
			".workflow_runs | sort_by(.created_at) | reverse",
		),
	});
}

async function ciProblem(
	sha: string,
	waitMinutes: number,
	pullRequestCounts: boolean,
): Promise<string | null> {
	const repository = process.env.GITHUB_REPOSITORY;
	if (!repository) return "GITHUB_REPOSITORY is not set.";
	const deadline = Date.now() + waitMinutes * 60_000;
	for (;;) {
		const runs = JSON.parse(
			run("gh", [
				"api",
				`repos/${repository}/commits/${sha}/check-runs?per_page=100`,
				"--jq",
				".check_runs",
			]),
		) as CheckRun[];
		const verdict = ciVerdict(runs, CI_CHECK);
		if (verdict.state === "passed") return journeysProblem(runs);
		if (verdict.state === "failed") return verdict.detail;
		if (pullRequestCounts) {
			const tested = pullRequestVerdict(repository, sha);
			if (tested.state === "passed") {
				console.log("A pull request passed with exactly these files.");
				return journeysProblem(runs);
			}
			if (tested.state === "failed") return tested.detail;
			console.log(tested.detail);
		}
		if (Date.now() >= deadline)
			return `${verdict.detail} Waited ${waitMinutes} minutes.`;
		console.log(`${verdict.detail} Waiting.`);
		await sleep(20_000);
	}
}

function onMain(sha: string): boolean {
	tryRun("git", ["fetch", "--quiet", "origin", "main"]);
	return (
		tryRun("git", ["merge-base", "--is-ancestor", sha, "origin/main"]) !== null
	);
}

async function main() {
	const [product, ...rest] = process.argv.slice(2);
	const option = (name: string) => {
		const at = rest.indexOf(name);
		return at === -1 ? undefined : rest[at + 1];
	};
	if (product !== "web" && product !== "desktop" && product !== "cli") {
		console.error("usage: release-preflight.ts web|desktop|cli [--tag <tag>]");
		process.exit(2);
	}
	const root = resolve(import.meta.dirname, "..");
	const sha =
		option("--sha") ??
		process.env.GITHUB_SHA ??
		run("git", ["rev-parse", "HEAD"]);
	const problems: string[] = [];

	if (product !== "web") {
		const prefix = product === "cli" ? "cli-v" : "desktop-v";
		const tag = option("--tag") ?? process.env.GITHUB_REF_NAME ?? "";
		const tagVersion = versionFromTag(tag, prefix);
		if (!tagVersion) {
			problems.push(
				`"${tag}" is not a ${prefix}<version> tag (for example ${prefix}1.2.3).`,
			);
		} else if (product === "cli") {
			const manifest = JSON.parse(
				readFileSync(
					resolve(root, "packages/ytimesy-cli/package.json"),
					"utf8",
				),
			) as { name: string; version: string };
			problems.push(
				...versionProblems({
					tagVersion,
					packageVersion: manifest.version,
					published: tryRun("npm", ["view", manifest.name, "version"]),
				}),
			);
		} else {
			const published = tryRun("gh", [
				"release",
				"list",
				"--exclude-drafts",
				"--limit",
				"100",
				"--json",
				"tagName",
				"--jq",
				`[.[].tagName | select(startswith("desktop-v"))] | .[]`,
			]);
			const newest = (published ?? "")
				.split("\n")
				.map((name) => versionFromTag(name, "desktop-v"))
				.filter((version): version is string => version !== null)
				.reduce<string | null>(
					(best, version) => (isNewerVersion(version, best) ? version : best),
					null,
				);
			problems.push(
				...versionProblems({
					tagVersion,
					packageVersion: null,
					published: newest,
				}),
			);
			const changelog = readFileSync(
				resolve(root, "packages/desktop/CHANGELOG.md"),
				"utf8",
			);
			if (!changelogHasVersion(changelog, tagVersion))
				problems.push(
					`packages/desktop/CHANGELOG.md has no "## [${tagVersion}]" section. Write what changed first.`,
				);
		}
	}

	if (!onMain(sha))
		problems.push(
			`Commit ${sha.slice(0, 9)} is not on main. Releases are cut from main only.`,
		);
	if (process.env.RELEASE_SKIP_CI === "true")
		console.warn("CI check skipped on request (RELEASE_SKIP_CI=true).");
	else if (problems.length === 0) {
		const problem = await ciProblem(
			sha,
			Number(option("--wait-minutes") ?? 30),
			product !== "cli",
		);
		if (problem) problems.push(problem);
	}

	if (problems.length) {
		console.error(
			`Not ready to release (${product}):\n- ${problems.join("\n- ")}`,
		);
		process.exit(1);
	}
	console.log(`Release preflight passed (${product}, ${sha.slice(0, 9)}).`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
