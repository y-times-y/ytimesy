/**
 * Runs paired sessions (docs/research/fresh-session-plan.md).
 *
 * node --import tsx evals/fresh-session/run.ts --out <folder> --scenarios all --pairs 1
 *
 * --model scripted (default) is offline. A real model runs only on the ChatGPT
 * subscription (YTIMESY_EVALUATION_CODEX_AUTH_FILE, as the other development
 * checks) and only with --live; no other route exists here.
 */
import { appendFile, mkdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { SCENARIOS } from "./scenarios";
import { scriptedRuntime } from "./scripted";
import { type Arm, runSession, type SessionResult } from "./session";
import { summarize } from "./summary";

const { values: flags } = parseArgs({
	options: {
		out: { type: "string" },
		/** Where the projects are made; the agent sees this path, so give it a neutral name. */
		work: { type: "string" },
		scenarios: { type: "string", default: "all" },
		arms: { type: "string", default: "current,fresh" },
		/** Pair numbers, e.g. 1 or 1-5; a pair's number seeds its files. */
		pairs: { type: "string", default: "1" },
		model: { type: "string", default: "scripted" },
		effort: { type: "string", default: "medium" },
		threshold: { type: "string", default: "32000" },
		surface: { type: "string", default: "lean" },
		live: { type: "boolean", default: false },
	},
});
if (!flags.out) throw new Error("--out names the folder for the records.");
const out = resolve(flags.out);
const scripted = flags.model === "scripted";
if (!scripted && !flags.work)
	throw new Error("--work is needed: the agent must not see the test's name.");
if (!scripted && !flags.live)
	throw new Error("A real model needs --live: it uses the ChatGPT plan.");
const surface = flags.surface === "current" ? "current" : "lean";
const scenarios = SCENARIOS.filter(
	({ id }) =>
		flags.scenarios === "all" || flags.scenarios.split(",").includes(id),
);
const arms = flags.arms.split(",") as Arm[];
const [first, last = first] = flags.pairs.split("-").map(Number);
if (
	!scenarios.length ||
	!first ||
	!last ||
	arms.some((arm) => !["current", "fresh"].includes(arm))
)
	throw new Error("Unknown scenario, arm or pair.");

const runsRoot = resolve(flags.work ?? join(out, "runs"));
const recordRoot = join(out, "records");
const file = join(out, "results.jsonl");
await mkdir(runsRoot, { recursive: true });
await mkdir(recordRoot, { recursive: true });
const log = (line: string) =>
	console.log(`${new Date().toISOString().slice(11, 19)} ${line}`);

let userId = "offline";
let close = async () => {};
let planUsed = async () => "";
if (!scripted) {
	if (!process.env.YTIMESY_EVALUATION_CODEX_AUTH_FILE)
		throw new Error("The subscription route needs the local sign-in file.");
	const { createOperatorEvaluationDatabase } = await import(
		"../../benchmarks/evaluation/operator-database"
	);
	const certificates = join(out, "database");
	await mkdir(certificates, { recursive: true, mode: 0o700 });
	const local = await createOperatorEvaluationDatabase(certificates);
	process.env.DATABASE_URL = local.databaseUrl;
	process.env.BETTER_AUTH_SECRET = local.secret;
	userId = local.userId;
	close = async () => {
		const { closeDatabase } = await import(
			"../../src/server/adapters/database"
		);
		await closeDatabase().catch(() => {});
		await local.close();
		await rm(certificates, { recursive: true, force: true });
	};
	const { readCodexSubscriptionUsage } = await import(
		"../../src/server/adapters/codex-subscription"
	);
	planUsed = async () => {
		const usage = await readCodexSubscriptionUsage(userId).catch(() => null);
		const limits = (
			usage?.limits as {
				rateLimitsByLimitId?: Record<
					string,
					{
						primary?: { usedPercent: number } | null;
						secondary?: { usedPercent: number } | null;
					}
				>;
			}
		)?.rateLimitsByLimitId?.codex;
		return `plan used: 5h ${limits?.primary?.usedPercent ?? "?"}%, week ${limits?.secondary?.usedPercent ?? "?"}%`;
	};
}
try {
	log(await planUsed());
	run: for (let pair = first; pair <= last; pair++)
		for (const [index, scenario] of scenarios.entries()) {
			// Which arm goes first alternates, so time of day and cache warmth do not favour one.
			const order = (pair + index) % 2 ? arms : [...arms].reverse();
			for (const arm of order) {
				const result = await runSession({
					scenario,
					arm,
					pair,
					surface,
					modelId: scripted ? "gpt-6.1-sol" : flags.model,
					reasoning: flags.effort,
					thresholdTokens: Number(flags.threshold),
					userId,
					runsRoot,
					recordRoot,
					log,
					runtime: async (cacheScope) => {
						if (scripted)
							return scriptedRuntime({
								scenario,
								seed: pair,
								surface,
								searches: true,
							});
						const { codexSubscriptionModel } = await import(
							"../../src/server/adapters/codex-subscription"
						);
						return codexSubscriptionModel(
							userId,
							flags.model,
							flags.effort,
							false,
							cacheScope,
						);
					},
				});
				await appendFile(file, `${JSON.stringify(result)}\n`);
				log(
					`${scenario.id} ${arm} #${pair}: ${result.failure ?? JSON.stringify(result.grade)} valid=${result.valid}`,
				);
				log(await planUsed());
				// A session cut by the plan's limit is not a result, and neither is the next one.
				if (/UsageLimit|usage limit/i.test(result.failure ?? "")) {
					log("Stopped: the plan's limit is used up.");
					break run;
				}
			}
		}
} finally {
	await close();
}
const results = (await readFile(file, "utf8"))
	.trim()
	.split("\n")
	.map((line) => JSON.parse(line) as SessionResult);
console.log(`\n${summarize(results)}`);
