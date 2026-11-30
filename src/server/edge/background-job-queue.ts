import {
	type BackgroundJob,
	backgroundJob,
	interruptedJobDecision,
} from "../../domain/background-job";
import { globalBudgetMode } from "../../domain/cloudflare-budget";
import {
	type ClaimedJob,
	finishJob,
	JOB_HEARTBEAT_MS,
	renewJobLease,
	requeueJob,
} from "../adapters/background-job-store";
import {
	deferralDelayMs,
	peerDeadlineReached,
	retryDelayMs,
	tryAdmitJob,
} from "./background-job-admission";
import {
	JobTimeLimitReached,
	runWithJobTimeLimit,
} from "./background-job-time-limit";

/** Background kinds that wait while the compute budget is degraded or paused globally. */
const NON_ESSENTIAL_JOB_KINDS: ReadonlySet<string> = new Set([
	"maintenance",
	"memory",
	"pr-evidence",
]);

/** How long a non-essential job waits when the global kill-switch is on. */
export const BUDGET_HOLD_MS = 30 * 60_000;

export type RunJob = (job: BackgroundJob) => Promise<"delivered" | "pending">;

/**
 * Runs one claimed job and records its outcome. The rules are the ones the
 * per-job Durable Object had: a run cut off earlier (a lapsed lease) runs again
 * when its kind is safe to repeat and fails closed otherwise; the global
 * budget switch and the isolate's memory budget hold a job without using an
 * attempt; a "pending" job (a busy peer) retries later; a run past its time
 * limit is treated as interrupted. Every write needs the claim's lease token,
 * so a run that lost its lease changes nothing. Never throws for a job's own
 * failure (it is recorded); a database failure propagates and the lapsed lease
 * lets the cron take the job again.
 */
export async function runClaimedJob(
	claim: ClaimedJob,
	run: RunJob,
	now: () => Date = () => new Date(),
): Promise<void> {
	const parsed = backgroundJob.safeParse(claim.payload);
	if (!parsed.success) {
		console.warn("Background job failed.", {
			id: claim.id,
			kind: claim.kind,
			reason: "invalid payload",
		});
		await finishJob(claim, "failed", "invalid payload", now());
		return;
	}
	const job = parsed.data;
	let { interruptions } = claim;
	if (claim.previous === "running") {
		// The lease lapsed: the run was cut off (a deploy, a crash, a
		// waitUntil window that closed). A job safe to repeat runs again;
		// any other fails closed, since its effects are unknown.
		if (interruptedJobDecision(job.kind, interruptions - 1) === "fail") {
			failed(job, "interrupted");
			await finishJob(claim, "failed", "interrupted", now());
			return;
		}
		console.warn("Background job interrupted; running it again.", {
			id: job.id,
			kind: job.kind,
			interruptions,
		});
	}
	const hold = async (delayMs: number) => {
		await requeueJob(claim, {
			runAt: new Date(now().getTime() + delayMs),
			attempts: claim.attempts,
			interruptions,
			now: now(),
		});
	};
	// The global compute kill-switch (YTIMESY_CF_BUDGET_GLOBAL=degrade|pause):
	// non-essential jobs wait and keep their attempts.
	if (
		NON_ESSENTIAL_JOB_KINDS.has(job.kind) &&
		globalBudgetMode(process.env.YTIMESY_CF_BUDGET_GLOBAL) !== "off"
	) {
		await hold(BUDGET_HOLD_MS);
		return;
	}
	// Memory-heavy kinds share the isolate's budget with other jobs; one that
	// does not fit waits and keeps its attempts.
	const release = tryAdmitJob(job.kind);
	if (!release) {
		await hold(deferralDelayMs());
		return;
	}
	// Keeps the lease while the job works; a killed isolate stops renewing and
	// the lease lapses, which is how the cron finds a cut-off run.
	const heartbeat = setInterval(() => {
		renewJobLease(claim, now()).catch(() => undefined);
	}, JOB_HEARTBEAT_MS);
	let outcome: "delivered" | "pending";
	// Wall time of the run per job kind. Numbers and the kind only.
	const startedAt = Date.now();
	try {
		outcome = await runWithJobTimeLimit(job, () => run(job));
		console.info("bgjob.run", {
			kind: job.kind,
			ms: Date.now() - startedAt,
			outcome,
		});
	} catch (error) {
		console.info("bgjob.run", {
			kind: job.kind,
			ms: Date.now() - startedAt,
			outcome: "error",
		});
		if (error instanceof JobTimeLimitReached) {
			// Like an interrupted run: replayed when safe (a few times at most).
			interruptions += 1;
			if (interruptedJobDecision(job.kind, interruptions - 1) === "fail") {
				failed(job, "time limit");
				await finishJob(claim, "failed", "time limit", now());
				return;
			}
			await hold(deferralDelayMs());
			return;
		}
		// Messages can carry provider or SQL diagnostics; log the class only.
		const reason = `error:${error instanceof Error ? error.name : "unknown"}`;
		failed(job, reason);
		await finishJob(claim, "failed", reason, now());
		return;
	} finally {
		clearInterval(heartbeat);
		release();
	}
	if (outcome === "delivered") {
		await finishJob(claim, "done", null, now());
		return;
	}
	const attempts = claim.attempts + 1;
	if (peerDeadlineReached(attempts, job.kind)) {
		failed(job, "peer delivery deadline exceeded");
		await finishJob(claim, "failed", "peer delivery deadline exceeded", now());
		return;
	}
	await requeueJob(claim, {
		runAt: new Date(now().getTime() + retryDelayMs(job.kind, claim.attempts)),
		attempts,
		interruptions,
		now: now(),
	});
}

function failed(job: BackgroundJob, reason: string) {
	console.warn("Background job failed.", {
		id: job.id,
		kind: job.kind,
		reason,
	});
}
