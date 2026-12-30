/**
 * The decisions of the after-deploy check (scripts/after-deploy-check.ts),
 * as plain functions with no I/O: which paths the check drives, whether a
 * run passed, whether to roll back, what to roll back, whether the rollback
 * landed, and the note written to the run summary. docs/after-deploy-check.md
 * has the whole flow.
 */
import {
	rollbackDecision,
	type ServingVersions,
} from "./production-deploy-steps";

/** The paths a person takes, in the order the check drives them. */
export const CHECK_PATHS = [
	{ id: "sign-in", label: "Sign in as the test account", turns: 0, needs: [] },
	{
		id: "thread-list",
		label: "The thread list loads",
		turns: 0,
		needs: ["sign-in"],
	},
	{
		id: "open-cloud-chat",
		label: "Open a cloud chat",
		turns: 0,
		needs: ["thread-list"],
	},
	{
		id: "send-reply",
		label: "Send one message on a cheap model, get a reply",
		turns: 1,
		needs: ["open-cloud-chat"],
	},
	{
		id: "switch-model",
		label: "Switch the chat's model, send again, the new model answers",
		turns: 1,
		needs: ["send-reply"],
	},
	{
		id: "stop-turn",
		label: "Stop a running turn",
		turns: 1,
		needs: ["open-cloud-chat"],
	},
	{
		id: "super-agent",
		label: "The Super agent opens and answers",
		turns: 1,
		needs: ["thread-list"],
	},
	{
		id: "reload-keeps-state",
		label: "Reload: the chat keeps its messages and model",
		turns: 0,
		needs: ["switch-model"],
	},
] as const satisfies readonly {
	id: string;
	label: string;
	turns: number;
	needs: readonly string[];
}[];

export type PathId = (typeof CHECK_PATHS)[number]["id"];

/** Model turns one full run starts (the stopped turn counts as one). */
export const TURNS_PER_RUN = CHECK_PATHS.reduce((sum, p) => sum + p.turns, 0);

export type PathOutcome = {
	readonly id: PathId;
	/** blocked: a path it needs failed, so it was not tried. */
	readonly status: "pass" | "fail" | "blocked" | "skipped";
	readonly detail?: string;
	readonly ms?: number;
};

/**
 * One run of the paths. `fault` is set when the run could not finish:
 * "site" when the site itself failed (it counts against the deploy),
 * "check" when the check's own machinery failed (no browser, the test
 * session refused for its rate limit): that says nothing about the deploy.
 */
export type CheckRun = {
	readonly paths: readonly PathOutcome[];
	readonly fault?: { readonly kind: "site" | "check"; readonly detail: string };
};

/** The paths that may not be tried because one they need did not pass. */
export function blockedBy(
	id: PathId,
	outcomes: ReadonlyMap<PathId, PathOutcome["status"]>,
): PathId | null {
	const path = CHECK_PATHS.find((p) => p.id === id);
	for (const need of path?.needs ?? []) {
		const status = outcomes.get(need as PathId);
		if (status !== "pass") return need as PathId;
	}
	return null;
}

export function runPassed(run: CheckRun) {
	return (
		!run.fault &&
		run.paths.length > 0 &&
		run.paths.every((p) => p.status === "pass" || p.status === "skipped")
	);
}

/** A failed run is confirmed by one more run before anything is rolled back, unless the check itself broke. */
export function shouldConfirm(runs: readonly CheckRun[]) {
	const last = runs.at(-1);
	return (
		runs.length === 1 &&
		last !== undefined &&
		!runPassed(last) &&
		last.fault?.kind !== "check"
	);
}

export type Verdict = {
	/**
	 * pass: the deploy stays. roll-back: the deploy failed a path twice.
	 * skipped: the check is not set up (a secret is missing). inconclusive:
	 * the check could not run; the deploy stays and a person looks.
	 */
	readonly action: "pass" | "roll-back" | "skipped" | "inconclusive";
	readonly headline: string;
	/** What failed, one line each (the last run's). */
	readonly failures: readonly string[];
	/** Paths that failed once and then passed. */
	readonly flaky: readonly PathId[];
};

const label = (id: PathId) => CHECK_PATHS.find((p) => p.id === id)?.label ?? id;

function failureLines(run: CheckRun) {
	const lines = run.paths
		.filter((p) => p.status === "fail")
		.map((p) => `${label(p.id)}: ${p.detail ?? "failed"}`);
	if (run.fault)
		lines.unshift(
			`${run.fault.kind === "site" ? "The site failed" : "The check could not run"}: ${run.fault.detail}`,
		);
	return lines;
}

/** The test account's own plan ran out: that says nothing about the deploy. */
const planUsedUp = (path: PathOutcome) =>
	path.status === "fail" &&
	/plan's (Codex )?usage is used up/.test(path.detail ?? "");

/**
 * Whether the test account's used-up plan explains every failure: one path
 * said so, and the others needed an answer from the same plan (2026-12-29: the
 * Super agent only timed out beside one that said it, and a good deploy was
 * rolled back).
 */
function onlyPlanUsedUp(run: CheckRun) {
	const failed = run.paths.filter((p) => p.status === "fail");
	const asksTheModel = (id: PathId) =>
		CHECK_PATHS.some((path) => path.id === id && path.turns > 0);
	return (
		!run.fault &&
		failed.some(planUsedUp) &&
		failed.every((p) => planUsedUp(p) || asksTheModel(p.id))
	);
}

/**
 * The verdict over the runs of one deploy (one, or two when the first
 * failed). A deploy is rolled back only when the confirming run fails too;
 * a failure of the check's own machinery never rolls anything back.
 */
export function verdict(
	runs: readonly CheckRun[],
	setup: { readonly missing: readonly string[] } = { missing: [] },
): Verdict {
	if (setup.missing.length)
		return {
			action: "skipped",
			headline: `After-deploy check skipped: missing ${setup.missing.join(", ")}. Nothing was checked and nothing was rolled back.`,
			failures: [],
			flaky: [],
		};
	const last = runs.at(-1);
	if (!last)
		return {
			action: "inconclusive",
			headline: "After-deploy check did not run.",
			failures: [],
			flaky: [],
		};
	const first = runs[0] as CheckRun;
	const flaky =
		runs.length > 1 && runPassed(last)
			? first.paths.filter((p) => p.status === "fail").map((p) => p.id)
			: [];
	if (runPassed(last))
		return {
			action: "pass",
			headline:
				flaky.length || (runs.length > 1 && first.fault)
					? "After-deploy check passed on its second run (the first failed; see below)."
					: "After-deploy check passed.",
			failures: runs.length > 1 ? failureLines(first) : [],
			flaky,
		};
	if (last.fault?.kind === "check")
		return {
			action: "inconclusive",
			headline:
				"After-deploy check could not run; the deploy was left in place. Look at it by hand.",
			failures: failureLines(last),
			flaky: [],
		};
	if (onlyPlanUsedUp(last))
		return {
			action: "inconclusive",
			headline:
				"After-deploy check could not finish: the test account's plan is used up. The deploy was left in place.",
			failures: failureLines(last),
			flaky: [],
		};
	return {
		action: "roll-back",
		headline:
			runs.length > 1
				? "After-deploy check failed twice; rolling back to the previous build."
				: "After-deploy check failed; rolling back to the previous build.",
		failures: failureLines(last),
		flaky: [],
	};
}

// ---- rollback ----

export type WorkerName = "edge" | "web";

/** What production served before the deploy, read by `after-deploy-check.ts capture`. */
export type RollbackPoint = {
	readonly capturedAt: string;
	readonly target: "production" | "development";
	readonly commit: string;
	/** The build each host reported: site /api/version, edge /health, origin /healthz. */
	readonly builds: {
		readonly site: string | null;
		readonly edge: string | null;
		readonly origin: string | null;
	};
	/** The origin's release pointer (releases/<hash>.tgz), or null without an origin. */
	readonly originRelease: string | null;
	readonly workers: Partial<
		Record<
			WorkerName,
			{ readonly script: string; readonly versions: ServingVersions }
		>
	>;
};

/** What serves now, read twice: when the check starts (what the deploy left) and again just before rolling back. */
export type ServingState = {
	readonly originRelease: string | null;
	readonly workers: Partial<Record<WorkerName, ServingVersions>>;
};

export type RollbackStep =
	| { readonly kind: "origin"; readonly from: string; readonly to: string }
	| {
			readonly kind: "worker";
			readonly name: WorkerName;
			readonly script: string;
			readonly versions: ServingVersions;
	  }
	| {
			readonly kind: "leave";
			readonly what: string;
			readonly reason: string;
			/** True when leaving it means the rollback is incomplete. */
			readonly problem: boolean;
	  };

/**
 * What to roll back. Each piece goes back only while it still serves what
 * the deploy left (`deployed`): a newer deploy since then is never undone.
 * A piece the deploy did not change (an origin-only release leaves the
 * Workers alone) is already on its previous state and is left.
 */
export function rollbackPlan(input: {
	readonly point: RollbackPoint;
	readonly deployed: ServingState;
	readonly current: ServingState;
}): RollbackStep[] {
	const { point, deployed, current } = input;
	const steps: RollbackStep[] = [];
	// The origin first: it serves the site.
	if (point.originRelease) {
		if (current.originRelease === point.originRelease)
			steps.push({
				kind: "leave",
				what: "origin",
				reason: "already on the previous release",
				problem: false,
			});
		else if (current.originRelease !== deployed.originRelease)
			steps.push({
				kind: "leave",
				what: "origin",
				reason: `another release (${current.originRelease ?? "none"}) replaced this deploy's; left as it is`,
				problem: true,
			});
		else
			steps.push({
				kind: "origin",
				from: current.originRelease ?? "",
				to: point.originRelease,
			});
	}
	for (const name of ["edge", "web"] as const) {
		const before = point.workers[name];
		if (!before) continue;
		const decision = rollbackDecision({
			deployed: deployed.workers[name] ?? [],
			previous: before.versions,
			current: current.workers[name] ?? [],
		});
		if (decision === "roll-back")
			steps.push({
				kind: "worker",
				name,
				script: before.script,
				versions: before.versions,
			});
		else
			steps.push({
				kind: "leave",
				what: `${name} Worker`,
				reason:
					decision === "already-previous"
						? "already on the previous version"
						: decision === "no-previous"
							? "no previous version was recorded"
							: "another deploy replaced this one; left as it is",
				problem: decision !== "already-previous",
			});
	}
	return steps;
}

/** One read of the build each host reports. */
export type BuildRead = {
	readonly site: string | null;
	readonly edge: string | null;
	readonly origin: string | null;
};

/**
 * The builds a successful rollback leaves: each host back on the build it
 * reported before the deploy. Hosts the target does not have (null in the
 * point) are not checked.
 */
export function buildsMatch(read: BuildRead, point: RollbackPoint["builds"]) {
	const wrong: string[] = [];
	for (const host of ["site", "edge", "origin"] as const) {
		const want = point[host];
		if (want === null) continue;
		if (read[host] !== want)
			wrong.push(`${host} serves ${read[host] ?? "nothing"}, not ${want}`);
	}
	return wrong;
}

/** Whether the last `streak` reads all match (open tabs reload in a loop while hosts disagree). */
export function rollbackVerified(
	reads: readonly BuildRead[],
	point: RollbackPoint["builds"],
	streak = 3,
) {
	const tail = reads.slice(-streak);
	return (
		tail.length === streak && tail.every((r) => !buildsMatch(r, point).length)
	);
}

/** Migration files a deploy added since the previous deploy (never rolled back). */
export function migrationsIn(changedFiles: readonly string[]) {
	return changedFiles
		.map((file) => file.trim())
		.filter((file) => /^supabase\/migrations\/[^/]+\.sql$/.test(file))
		.sort();
}

export type RollbackOutcome = {
	readonly steps: readonly RollbackStep[];
	/** Steps that were tried and failed, with why. */
	readonly errors: readonly string[];
	readonly verified: boolean;
	readonly lastRead?: BuildRead;
};

/** The short note for the run summary and the `deploy-check` issue. */
export function summaryMarkdown(input: {
	readonly verdict: Verdict;
	readonly runs: readonly CheckRun[];
	readonly target: string;
	readonly build: string | null;
	readonly seconds: number;
	readonly turns: number;
	readonly point?: RollbackPoint;
	readonly rollback?: RollbackOutcome;
	readonly migrations: readonly string[];
	/** Things seen that do not fail a path (one line each). */
	readonly warnings?: readonly string[];
	readonly runUrl?: string;
}): string {
	const lines = [`## After-deploy check (${input.target})`, ""];
	lines.push(`**${input.verdict.headline}**`, "");
	lines.push(
		`Build ${input.build ?? "unknown"}; ${input.runs.length} run(s), ${Math.round(input.seconds)} s, ${input.turns} model turn(s).`,
		"",
	);
	const last = input.runs.at(-1);
	if (last?.paths.length) {
		lines.push("| Path | Result | Time |", "| --- | --- | --- |");
		for (const p of last.paths)
			lines.push(
				`| ${label(p.id)} | ${p.status}${p.detail && p.status !== "pass" ? `: ${p.detail.replaceAll("|", "/").slice(0, 160)}` : ""} | ${p.ms === undefined ? "" : `${(p.ms / 1000).toFixed(1)} s`} |`,
			);
		lines.push("");
	}
	if (input.verdict.failures.length) {
		lines.push("What failed:");
		for (const f of input.verdict.failures) lines.push(`- ${f}`);
		lines.push("");
	}
	if (input.warnings?.length) {
		lines.push("Seen, not failing a path:");
		for (const w of new Set(input.warnings)) lines.push(`- ${w}`);
		lines.push("");
	}
	if (input.verdict.flaky.length)
		lines.push(
			`Failed once, then passed: ${input.verdict.flaky.map(label).join(", ")}.`,
			"",
		);
	if (input.rollback) {
		const r = input.rollback;
		lines.push("### Rollback", "");
		for (const step of r.steps)
			lines.push(
				step.kind === "origin"
					? `- origin: release ${step.from} back to ${step.to}`
					: step.kind === "worker"
						? `- ${step.name} Worker (${step.script}): back to ${step.versions.map((v) => `${v.versionId}@${v.percentage}%`).join(", ")}`
						: `- ${step.what}: ${step.reason}${step.problem ? " (needs a person)" : ""}`,
			);
		for (const e of r.errors) lines.push(`- failed: ${e}`);
		lines.push(
			"",
			r.verified
				? `Verified: every host serves the previous build again (${[input.point?.builds.site, input.point?.builds.edge, input.point?.builds.origin].filter(Boolean)[0] ?? "unknown"}).`
				: `NOT verified: the hosts do not all serve the previous build${r.lastRead ? ` (site ${r.lastRead.site}, edge ${r.lastRead.edge}, origin ${r.lastRead.origin})` : ""}. Roll back by hand (docs/after-deploy-check.md).`,
			"",
		);
	}
	if (input.migrations.length)
		lines.push(
			`Database migrations in this deploy are NOT rolled back: ${input.migrations.map((m) => `\`${m.split("/").pop()}\``).join(", ")}. The previous build runs on the migrated database.`,
			"",
		);
	if (input.runUrl) lines.push(`Run: ${input.runUrl}`, "");
	return lines.join("\n");
}

/**
 * Every message of a chat, as a person finds them: a long transcript renders
 * only the rows near the view, so read what shows, scroll to the top, read
 * again, until `quietRounds` scrolls in a row add nothing (the approach of
 * TRANSCRIPT_USER_MESSAGES in packages/desktop/e2e/web.ts). Returns each
 * message once; the order is the order first seen, not the chat's.
 */
export async function collectByScrolling(input: {
	/** The rows rendered now, one line each. */
	readonly read: () => Promise<readonly string[]>;
	/** Scrolls the transcript to its top (older rows may mount or load). */
	readonly scrollToTop: () => Promise<void>;
	readonly pause: () => Promise<void>;
	readonly maxRounds?: number;
	readonly quietRounds?: number;
}): Promise<string[]> {
	const seen = new Set<string>();
	const collect = async () => {
		for (const line of await input.read()) seen.add(line);
	};
	await collect();
	let quiet = 0;
	const quietNeeded = input.quietRounds ?? 3;
	for (
		let round = 0;
		round < (input.maxRounds ?? 40) && quiet < quietNeeded;
		round++
	) {
		const before = seen.size;
		await input.scrollToTop();
		await input.pause();
		await collect();
		quiet = seen.size === before ? quiet + 1 : 0;
	}
	return [...seen];
}

/** Letters of other alphabets that look like a plain one; a model sometimes answers with them. */
const LOOKALIKES: Readonly<Record<string, string>> = {
	// Cyrillic
	а: "a",
	е: "e",
	о: "o",
	р: "p",
	с: "c",
	х: "x",
	у: "y",
	і: "i",
	ј: "j",
	ѕ: "s",
	һ: "h",
	ԁ: "d",
	ԛ: "q",
	ԝ: "w",
	// Greek
	α: "a",
	ο: "o",
	ν: "v",
	ρ: "p",
	ι: "i",
};

function plainLetters(text: string) {
	return text
		.normalize("NFKC")
		.toLowerCase()
		.replace(/[\u200b-\u200d\u2060\ufeff]/g, "")
		.replace(/\P{ASCII}/gu, (letter) => LOOKALIKES[letter] ?? letter);
}

/** Whether a reply holds the word it was asked for, lookalike letters read as plain ones. */
export function replyHolds(reply: string, word: string) {
	return plainLetters(reply).includes(plainLetters(word));
}

/** Why a wait for `word` ended without it: a wrong answer is quoted, never called no reply. */
export function missingReply(
	word: string,
	lastReply: string | null,
	timeoutMs: number,
) {
	const seconds = `${Math.round(timeoutMs / 1000)} s`;
	if (!lastReply?.trim()) return `no reply in ${seconds}`;
	const quoted = lastReply
		.trim()
		.replace(/\s+/g, " ")
		.slice(0, 160)
		.replace(
			/[^\x20-\x7e]/g,
			(letter) => `\\u${letter.charCodeAt(0).toString(16).padStart(4, "0")}`,
		);
	return `no reply with "${word}" in ${seconds}; the last reply was "${quoted}"`;
}

/** The newest error the chat shows after the message holding `word`, from its rows in page order. */
export function problemAfterMessage(
	rows: readonly { readonly kind: "user" | "problem"; readonly text: string }[],
	word: string,
): string | null {
	const asked = rows.findLastIndex(
		(row) => row.kind === "user" && row.text.includes(word),
	);
	return asked < 0 ? null : (rows.slice(asked + 1).at(-1)?.text ?? null);
}
