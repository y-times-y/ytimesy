/**
 * The after-deploy check (docs/after-deploy-check.md). Right after a
 * production deploy goes live, the synthetic test account drives the live
 * site through the main paths; if one fails twice, the deploy is rolled back
 * to what served before it, and the rollback is verified.
 *
 *   # Before the deploy: record what serves now (Worker versions, origin release, builds).
 *   node --import tsx scripts/after-deploy-check.ts capture --target production --out point.json
 *
 *   # After it: drive the paths; roll back on a confirmed failure.
 *   node --import tsx scripts/after-deploy-check.ts check --target production --point point.json
 *
 *   # Only look: drive the paths, print what would be rolled back, change nothing.
 *   node --import tsx scripts/after-deploy-check.ts check --target production --observe-only
 *
 *   # By hand: put the target back on a recorded point now.
 *   node --import tsx scripts/after-deploy-check.ts rollback --target production --point point.json
 *
 * Needs YTIMESY_TEST_SESSION_TOKEN (the test account), and for capture and
 * rollback CLOUDFLARE_API_TOKEN (or CLOUDFLARE_DEPLOY_TOKEN) and AWS access
 * (the deploy user's keys). A missing secret skips the check with a warning;
 * it never fails a deploy for that. Model turns go only through the test
 * account's ChatGPT subscription connection: four one-word turns per run.
 *
 * Exit codes: 0 passed, skipped or inconclusive (the check could not run;
 * the deploy stays, a warning and an issue say why); 1 failed and rolled
 * back (or would have, with --observe-only); 2 bad usage; 3 failed and the
 * rollback did not verify or was not possible (a person must act now).
 */
import { execFileSync } from "node:child_process";
import {
	appendFileSync,
	mkdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { runJourneys } from "./after-deploy-journeys";
import {
	type CheckRun,
	migrationsIn,
	type RollbackOutcome,
	type RollbackPoint,
	rollbackPlan,
	type ServingState,
	shouldConfirm,
	summaryMarkdown,
	verdict,
	type WorkerName,
} from "./after-deploy-plan";
import {
	type AwsCli,
	capturePoint,
	cloudflareAccountId,
	executeRollback,
	PRODUCTION_HOSTS,
	readServing,
	type ServingDeps,
	type TargetHosts,
} from "./after-deploy-rollback";

const { values, positionals } = parseArgs({
	args: process.argv.slice(2),
	allowPositionals: true,
	strict: true,
	options: {
		target: { type: "string", default: "production" },
		point: { type: "string" },
		out: { type: "string" },
		base: { type: "string" },
		"observe-only": { type: "boolean", default: false },
		artifacts: { type: "string", default: "after-deploy-artifacts" },
		summary: { type: "string" },
		result: { type: "string" },
		"migrations-since": { type: "string" },
		"reply-timeout": { type: "string", default: "150000" },
		"skip-model-paths": { type: "boolean", default: false },
		// Overrides for a target's hosts (the development proof's canary Workers).
		"site-url": { type: "string" },
		"edge-url": { type: "string" },
		"origin-url": { type: "string" },
		workers: { type: "string" },
		"no-origin": { type: "boolean", default: false },
		"verify-timeout": { type: "string", default: "360000" },
		/** 1 turns off the confirming run (local trials only). */
		"max-runs": { type: "string", default: "2" },
	},
});
const command = positionals[0];
if (!command || !["capture", "check", "rollback"].includes(command)) {
	console.error(
		"Usage: after-deploy-check.ts <capture|check|rollback> --target production|development [options]",
	);
	process.exit(2);
}
const target = values.target === "development" ? "development" : "production";
if (values.target !== target) {
	console.error(`Unknown target ${values.target}.`);
	process.exit(2);
}

const cloudflareToken =
	process.env.CLOUDFLARE_API_TOKEN ||
	process.env.CLOUDFLARE_DEPLOY_TOKEN ||
	wranglerLoginToken();

/** On a developer machine: the newest wrangler login's token (development only; never printed). */
function wranglerLoginToken(): string | undefined {
	if (target !== "development") return undefined;
	const found = [
		join(homedir(), ".wrangler/config/default.toml"),
		join(homedir(), "Library/Preferences/.wrangler/config/default.toml"),
		join(homedir(), ".config/.wrangler/config/default.toml"),
	].flatMap((file) => {
		try {
			const token = /oauth_token\s*=\s*"([^"]+)"/.exec(
				readFileSync(file, "utf8"),
			)?.[1];
			return token ? [{ token, at: statSync(file).mtimeMs }] : [];
		} catch {
			return [];
		}
	});
	return found.sort((a, b) => b.at - a.at)[0]?.token;
}

const aws: AwsCli = (args) =>
	execFileSync("aws", [...args, "--region", "us-east-1"], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		maxBuffer: 32 * 1024 * 1024,
	});
function awsWorks() {
	if (!process.env.AWS_ACCESS_KEY_ID && !process.env.AWS_PROFILE) return false;
	try {
		aws(["sts", "get-caller-identity", "--output", "text"]);
		return true;
	} catch {
		return false;
	}
}

async function hostsFor(accountId: string | null): Promise<TargetHosts> {
	const workerOverride = values.workers
		? (Object.fromEntries(
				values.workers
					.split(",")
					.map((pair) => pair.split("=") as [WorkerName, string]),
			) as Partial<Record<WorkerName, string>>)
		: null;
	let hosts: TargetHosts;
	if (target === "production") hosts = PRODUCTION_HOSTS;
	else {
		// Development: the edge Worker on workers.dev; the web app runs where --base says.
		let edge: string | null = null;
		if (accountId && cloudflareToken) {
			const sub = await fetch(
				`https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/subdomain`,
				{ headers: { authorization: `Bearer ${cloudflareToken}` } },
			)
				.then((r) => r.json() as Promise<{ result?: { subdomain?: string } }>)
				.catch(() => ({}) as { result?: { subdomain?: string } });
			if (sub.result?.subdomain)
				edge = `https://ytimesy-edge-executor-development.${sub.result.subdomain}.workers.dev/health`;
		}
		hosts = {
			name: "development",
			site: values.base
				? new URL("/api/version", values.base).toString()
				: null,
			edge,
			origin: null,
			workers: { edge: "ytimesy-edge-executor-development" },
			hasOrigin: false,
		};
	}
	return {
		...hosts,
		...(values["site-url"] !== undefined
			? { site: values["site-url"] || null }
			: {}),
		...(values["edge-url"] !== undefined
			? { edge: values["edge-url"] || null }
			: {}),
		...(values["origin-url"] !== undefined
			? { origin: values["origin-url"] || null }
			: {}),
		...(workerOverride ? { workers: workerOverride } : {}),
		...(values["no-origin"] ? { hasOrigin: false, origin: null } : {}),
	};
}

async function servingDeps(): Promise<ServingDeps & { problems: string[] }> {
	const problems: string[] = [];
	let accountId: string | null = null;
	if (cloudflareToken)
		try {
			accountId = await cloudflareAccountId(fetch, cloudflareToken);
		} catch (error) {
			problems.push(
				`Cloudflare: ${error instanceof Error ? error.message : error}`,
			);
		}
	else
		problems.push(
			"no Cloudflare token (CLOUDFLARE_API_TOKEN or CLOUDFLARE_DEPLOY_TOKEN)",
		);
	const hasAws = awsWorks();
	return {
		fetcher: fetch,
		token: accountId ? (cloudflareToken ?? null) : null,
		accountId,
		aws: hasAws ? aws : null,
		problems,
	};
}

function git(...args: string[]) {
	try {
		return execFileSync("git", args, { encoding: "utf8" }).trim();
	} catch {
		return "";
	}
}

/** To the log, the run's summary page and the --summary file (the issue's body). */
function writeSummary(text: string) {
	console.log(text);
	if (process.env.GITHUB_STEP_SUMMARY)
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
	if (values.summary) writeFileSync(values.summary, `${text}\n`);
}

if (command === "capture") {
	const deps = await servingDeps();
	const hosts = await hostsFor(deps.accountId);
	if (hosts.hasOrigin && !deps.aws)
		deps.problems.push("no AWS access to read the origin's release");
	// A deploy without a rollback point could not be undone automatically: retry
	// a passing hiccup, then stop the deploy before anything ships.
	let point: RollbackPoint | null = null;
	for (let attempt = 1; !point; attempt++) {
		try {
			point = await capturePoint(
				deps,
				hosts,
				git("rev-parse", "--short=12", "HEAD"),
			);
		} catch (error) {
			if (attempt >= 3) {
				console.log(
					`::error title=No rollback point::${error instanceof Error ? error.message : error}. Nothing was deployed.`,
				);
				process.exit(3);
			}
			await new Promise((r) => setTimeout(r, 10_000 * attempt));
		}
	}
	const out = values.out ?? "rollback-point.json";
	writeFileSync(out, `${JSON.stringify(point, null, 2)}\n`);
	console.log(
		`Rollback point (${target}): builds site ${point.builds.site} edge ${point.builds.edge} origin ${point.builds.origin}; origin ${point.originRelease ?? "none"}; ${Object.entries(
			point.workers,
		)
			.map(
				([n, w]) =>
					`${n} ${w?.versions.map((v) => v.versionId).join("+") || "none"}`,
			)
			.join(", ")}.`,
	);
	for (const p of deps.problems)
		console.log(
			`::warning::Rollback point is incomplete: ${p}. A failed check cannot roll that part back.`,
		);
	process.exit(0);
}

const point: RollbackPoint | null = values.point
	? (JSON.parse(readFileSync(values.point, "utf8")) as RollbackPoint)
	: null;

if (command === "rollback") {
	if (!point) {
		console.error("Pass --point <file> (from capture).");
		process.exit(2);
	}
	const deps = await servingDeps();
	const hosts = await hostsFor(deps.accountId);
	const current = await readServing(deps, hosts);
	const outcome = await executeRollback({
		point,
		deployed: current,
		hosts,
		deps,
		log: (line) => console.log(line),
		verifyTimeoutMs: Number(values["verify-timeout"]),
		message: "Rolled back by hand (after-deploy-check.ts rollback).",
	});
	console.log(JSON.stringify(outcome, null, 2));
	process.exit(outcome.verified ? 0 : 3);
}

// ---- check ----
/** Things seen that do not fail a path. */
const warnings: string[] = [];
const started = Date.now();
const base =
	values.base ??
	(target === "production" ? "https://ytimesy.com" : "http://127.0.0.1:3000");
const observeOnly = values["observe-only"];
const missing = process.env.YTIMESY_TEST_SESSION_TOKEN
	? []
	: ["YTIMESY_TEST_SESSION_TOKEN"];
const migrations = values["migrations-since"]
	? migrationsIn(
			git(
				"diff",
				"--name-only",
				`${values["migrations-since"]}..HEAD`,
				"--",
				"supabase/migrations",
			).split("\n"),
		)
	: [];
const runUrl = process.env.GITHUB_RUN_ID
	? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
	: undefined;

function finish(result: {
	action: string;
	exitCode: number;
	summary: string;
	rollback?: RollbackOutcome;
}) {
	writeSummary(result.summary);
	if (values.result)
		writeFileSync(
			values.result,
			`${JSON.stringify(
				{
					action: result.action,
					observeOnly,
					rolledBack: Boolean(result.rollback),
					verified: result.rollback?.verified ?? null,
					migrations,
					exitCode: result.exitCode,
				},
				null,
				2,
			)}\n`,
		);
	process.exit(result.exitCode);
}

if (missing.length) {
	const v = verdict([], { missing });
	console.log(`::warning title=After-deploy check skipped::${v.headline}`);
	finish({
		action: v.action,
		exitCode: 0,
		summary: summaryMarkdown({
			verdict: v,
			runs: [],
			target,
			build: null,
			seconds: 0,
			turns: 0,
			migrations,
			warnings,
			runUrl,
		}),
	});
}

// What the deploy left, read before the paths run: a rollback undoes only that.
const deps = observeOnly ? null : await servingDeps();
const hosts = await hostsFor(deps?.accountId ?? null);
let deployed: ServingState | null = null;
const rollbackProblems: string[] = [];
if (!observeOnly) {
	if (!point)
		rollbackProblems.push(
			"no rollback point (--point) was recorded before the deploy",
		);
	if (deps) {
		rollbackProblems.push(...deps.problems);
		if (hosts.hasOrigin && !deps.aws)
			rollbackProblems.push("no AWS access for the origin");
		try {
			deployed = await readServing(deps, hosts);
		} catch (error) {
			rollbackProblems.push(
				`could not read what serves now: ${error instanceof Error ? error.message : error}`,
			);
		}
	}
	for (const p of rollbackProblems)
		console.log(
			`::warning title=After-deploy check::Rollback not possible for every part: ${p}`,
		);
}

mkdirSync(values.artifacts, { recursive: true });
const runs: CheckRun[] = [];
let turns = 0;
let build: string | null = null;
const modelPaths = [
	"send-reply",
	"switch-model",
	"stop-turn",
	"super-agent",
	"reload-keeps-state",
] as const;
for (let attempt = 1; attempt <= Number(values["max-runs"]); attempt++) {
	console.log(`Run ${attempt} against ${base}:`);
	const result = await runJourneys({
		base,
		token: process.env.YTIMESY_TEST_SESSION_TOKEN as string,
		caller: `after-deploy-check:${process.env.GITHUB_RUN_ID ?? "local"}:${attempt}`,
		artifacts: join(values.artifacts, `run-${attempt}`),
		replyTimeoutMs: Number(values["reply-timeout"]),
		log: (line) => console.log(line),
		skip: values["skip-model-paths"] ? [...modelPaths] : [],
	});
	runs.push(result);
	turns += result.turns;
	warnings.push(...(result.warnings ?? []));
	build = result.build ?? build;
	if (!shouldConfirm(runs)) break;
	console.log("A path failed; running every path once more before deciding.");
}

const v = verdict(runs);
const seconds = (Date.now() - started) / 1000;
if (v.action === "roll-back" && observeOnly) {
	const plan =
		point && deployed
			? rollbackPlan({ point, deployed, current: deployed })
			: [];
	finish({
		action: "would-roll-back",
		exitCode: 1,
		summary: `${summaryMarkdown({ verdict: v, runs, target, build, seconds, turns, migrations, warnings, runUrl })}\nObserve only: nothing was rolled back.${plan.length ? ` It would have: ${JSON.stringify(plan)}` : ""}\n`,
	});
}
if (v.action === "roll-back" && point && deps && deployed) {
	console.log("Rolling back.");
	const rollback = await executeRollback({
		point,
		deployed,
		hosts,
		deps,
		log: (line) => console.log(line),
		verifyTimeoutMs: Number(values["verify-timeout"]),
	});
	const text = summaryMarkdown({
		verdict: v,
		runs,
		target,
		build,
		seconds: (Date.now() - started) / 1000,
		turns,
		point,
		rollback,
		migrations,
		warnings,
		runUrl,
	});
	if (!rollback.verified)
		console.log(
			"::error title=Rollback not verified::The deploy failed its check and the rollback did not verify. Act now: docs/after-deploy-check.md.",
		);
	else console.log(`::error title=Deploy rolled back::${v.headline}`);
	finish({
		action: "rolled-back",
		exitCode: rollback.verified ? 1 : 3,
		summary: text,
		rollback,
	});
}
if (v.action === "roll-back") {
	console.log(
		`::error title=Deploy failed its check::It could not be rolled back automatically (${rollbackProblems.join("; ")}).`,
	);
	finish({
		action: "roll-back-impossible",
		exitCode: 3,
		summary: `${summaryMarkdown({ verdict: v, runs, target, build, seconds, turns, migrations, warnings, runUrl })}\nNOT rolled back: ${rollbackProblems.join("; ")}. Roll back by hand (docs/after-deploy-check.md).\n`,
	});
}
if (v.action === "inconclusive")
	console.log(`::warning title=After-deploy check inconclusive::${v.headline}`);
if (v.flaky.length)
	console.log(
		`::warning title=After-deploy check flaky::${v.flaky.join(", ")} failed once, then passed.`,
	);
finish({
	action: v.flaky.length ? "pass-flaky" : v.action,
	// Inconclusive leaves the deploy in place: the step passes, the warning and the issue say why.
	exitCode: 0,
	summary: summaryMarkdown({
		verdict: v,
		runs,
		target,
		build,
		seconds,
		turns,
		migrations,
		warnings,
		runUrl,
	}),
});
