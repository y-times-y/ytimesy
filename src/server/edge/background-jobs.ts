import { DurableObject } from "cloudflare:workers";
import { Effect } from "effect";
import { type BackgroundJob, backgroundJob } from "../../domain/background-job";
import {
	BUDGET_PAUSED_MESSAGE,
	isSpendingCapError,
} from "../../domain/cloudflare-budget";
import { modelConversationName } from "../../domain/model-conversation-routing";
import { withBackgroundJobDispatcher } from "../adapters/background-job-dispatch";
import {
	claimJobs,
	deleteExpiredJobs,
	insertJob,
	type JobState,
} from "../adapters/background-job-store";
import { withCodexSubscriptionEgress } from "../adapters/codex-subscription-transport";
import { withDatabaseScope } from "../adapters/database-scope";
import { withEc2Workspaces } from "../adapters/ec2-workspace/live";
import { readFreestyleApiKey } from "../adapters/freestyle/api-key";
import { createFreestyleWorkspaceMachines } from "../adapters/freestyle/workspace-machines";
import {
	admitQueuedTurnsWith,
	type TurnStartRequest,
} from "../adapters/turn-start";
import { deliverBackgroundJob } from "../services/background-job-delivery";
import { jobExecutionContext } from "./background-job-context";
import { runClaimedJob } from "./background-job-queue";
import { budgetAdmission } from "./budget-admission";
import { durableObjectLocation } from "./durable-object-location";
import type { EdgeExecutorEnvironment } from "./environment";
import { withEdgeModelEndpoints } from "./model-endpoint";

/**
 * Background jobs are short (seconds to a few minutes), so they run inside one
 * Worker invocation: the cron handler runs its periodic jobs directly, and
 * on-demand jobs are rows in Postgres that a Worker invocation claims and runs. Long work is handed to
 * the chat or project-environment Durable Objects instead (see docs/edge-architecture-migration.md).
 */
export function runBackgroundJob(
	env: EdgeExecutorEnvironment,
	job: BackgroundJob,
): Promise<"delivered" | "pending"> {
	return withDatabaseScope(
		env.HYPERDRIVE.connectionString,
		() =>
			withBackgroundJobDispatcher(
				async (next) => {
					await startBackgroundJob(env, next);
				},
				async () => {
					if (job.kind === "model-admission") {
						await admitQueuedTurns(env);
						return "delivered";
					}
					if (job.kind === "prepare") {
						if (env.ENVIRONMENT_EXECUTION_ENABLED !== "1")
							throw new Error("Environment execution is disabled.");
						await env.PROJECT_ENVIRONMENTS.getByName(
							job.workspaceId,
							durableObjectLocation(),
						).start({
							requestId: job.id,
							workspaceId: job.workspaceId,
							force: job.force,
							repairModel: job.repairModel,
						});
						return "delivered";
					}
					// Memory jobs, held sends and a project's setup start run on the
					// user's model route, which may be their ChatGPT plan.
					if (
						job.kind === "memory" ||
						job.kind === "held-sends" ||
						job.kind === "project-setup"
					)
						return withCodexSubscriptionEgress(
							(input, options) => env.CODEX_EGRESS.fetch(input, options),
							() =>
								withEdgeModelEndpoints(() =>
									deliverBackgroundJob(
										withEc2Workspaces(
											createFreestyleWorkspaceMachines(
												Effect.runSync(readFreestyleApiKey()),
											),
										),
										job,
									),
								),
						);
					return withEdgeModelEndpoints(() =>
						deliverBackgroundJob(
							withEc2Workspaces(
								createFreestyleWorkspaceMachines(
									Effect.runSync(readFreestyleApiKey()),
								),
							),
							job,
						),
					);
				},
			),
		null,
	);
}

/**
 * Claims queued chat turns (within the concurrency limits) and starts each in
 * its chat's ModelConversation. Safe to repeat: a claim takes a turn once, so
 * a second pass finds nothing. Runs inside a database scope.
 */
export async function admitQueuedTurns(env: EdgeExecutorEnvironment) {
	if (process.env.MODEL_EXECUTION_ENABLED !== "1")
		throw new Error("Model execution is disabled.");
	await admitQueuedTurnsWith((turn) => startClaimedTurn(env, turn));
}

/**
 * Hands a claimed turn to its chat's loop; idempotent for the same turn and
 * lease. "held": the monthly compute budget (or the global pause) keeps the
 * turn queued; the caller releases its claim. A turn already running is
 * never asked about.
 */
export async function startClaimedTurn(
	env: EdgeExecutorEnvironment,
	turn: TurnStartRequest,
): Promise<boolean | "held" | "paused"> {
	const scope = { userId: turn.userId, sessionId: turn.sessionId };
	const admission = await budgetAdmission(env, turn.userId);
	if (admission.action === "hold") {
		console.warn("Turn held by the compute budget.", {
			message: admission.message,
		});
		return admission.message === BUDGET_PAUSED_MESSAGE ? "paused" : "held";
	}
	try {
		return await env.MODEL_CONVERSATIONS.getByName(
			modelConversationName(scope),
			durableObjectLocation(),
		).startTurn(
			scope,
			{ turnId: turn.turnId, leaseId: turn.leaseId },
			{ degraded: admission.degraded },
		);
	} catch (error) {
		// Cloudflare's account spending cap: the same message, not a generic failure.
		if (isSpendingCapError(error)) return "held";
		throw error;
	}
}

/**
 * Idempotent by job ID: admitting the same job again only reports its state.
 * The job is recorded in Postgres; when this invocation is a Worker request or
 * cron tick (it has an execution context) the job also starts at once in that
 * Worker, billed for CPU only. A caller without one (a Durable Object) leaves
 * the job to the minute's cron.
 */
export async function startBackgroundJob(
	env: EdgeExecutorEnvironment,
	job: BackgroundJob,
): Promise<JobState> {
	const parsed = backgroundJob.parse(job);
	const { state, created } = await insertJob(parsed);
	const ctx = jobExecutionContext();
	if (created && ctx)
		ctx.waitUntil(
			runQueuedJobs(env, { id: parsed.id }).catch(() => {
				console.warn("Background job start failed; the cron retries it.", {
					kind: parsed.kind,
				});
			}),
		);
	return state;
}

/** Most due jobs one cron tick takes; the rest wait for the next. */
export const CRON_JOB_BATCH = 25;

/**
 * Claims due jobs (one by id, or a batch for the cron) and runs them in
 * parallel. Opens its own database scope: it outlives the request that
 * admitted the job, whose connections close with it.
 */
export function runQueuedJobs(
	env: EdgeExecutorEnvironment,
	options: { id?: string; limit?: number } = {},
): Promise<void> {
	return withDatabaseScope(
		env.HYPERDRIVE.connectionString,
		async () => {
			const claims = await claimJobs({
				limit: options.limit ?? CRON_JOB_BATCH,
				...(options.id ? { id: options.id } : {}),
			});
			const results = await Promise.allSettled(
				claims.map((claim) =>
					runClaimedJob(claim, (job) => runBackgroundJob(env, job)),
				),
			);
			if (results.some((result) => result.status === "rejected"))
				console.warn(
					"Background job bookkeeping failed; its lease will lapse.",
				);
		},
		null,
	);
}

/** Drops records past their retention (the cron calls this hourly). */
export function deleteExpiredJobRecords(env: EdgeExecutorEnvironment) {
	return withDatabaseScope(
		env.HYPERDRIVE.connectionString,
		() => deleteExpiredJobs(),
		null,
	);
}

/**
 * Empty shell. On-demand jobs used to run one per instance of this class,
 * billed for the wall time they waited. They are rows in Postgres now (see
 * startBackgroundJob). The class and its binding stay because deleting a
 * Durable Object class needs a migration the infra guard refuses. A record an
 * older version left in an instance moves to Postgres when its alarm fires.
 */
export class BackgroundJobRunner extends DurableObject<EdgeExecutorEnvironment> {
	async alarm() {
		const record = await this.ctx.storage.get<{
			job: BackgroundJob;
			state: string;
		}>("job");
		if (record && (record.state === "queued" || record.state === "running"))
			await withDatabaseScope(
				this.env.HYPERDRIVE.connectionString,
				() => insertJob(record.job),
				null,
			);
		await this.ctx.storage.deleteAll();
	}
}
