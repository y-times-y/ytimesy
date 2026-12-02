import { randomUUID } from "node:crypto";
import type { BackgroundJob } from "../../domain/background-job";
import { database } from "./database";
import { retryDroppedConnection } from "./dropped-connection-retry";

export type JobState = "queued" | "running" | "done" | "failed";

/** A job this runner now holds the lease on. */
export type ClaimedJob = {
	id: string;
	payload: unknown;
	kind: string;
	attempts: number;
	/** Includes this claim when it took over a run that was cut off. */
	interruptions: number;
	/** "running": the claim took over a lapsed lease, i.e. a cut-off run. */
	previous: "queued" | "running";
	leaseToken: string;
};

/** How long a lease holds without a heartbeat; a cut-off run is found after this. */
export const JOB_LEASE_MS = 90_000;
export const JOB_HEARTBEAT_MS = 30_000;
/** Finished and failed records are kept this long so a repeated admission stays a no-op. */
export const JOB_RECORD_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Records the job; idempotent by id. Returns the state of the record that
 * exists after the call and whether this call created it.
 */
export async function insertJob(
	job: BackgroundJob,
	now: Date = new Date(),
): Promise<{ state: JobState; created: boolean }> {
	// Idempotent by id, so a connection dropped mid-statement is safe to repeat
	// (under load a chat object's turn failed here on one dropped connection).
	const inserted = await retryDroppedConnection(() =>
		database().query<{ state: JobState }>(
			`insert into background_job (id, kind, payload, run_at, created_at, updated_at)
		 values ($1, $2, $3::jsonb, $4, $4, $4)
		 on conflict (id) do nothing
		 returning state`,
			[job.id, job.kind, JSON.stringify(job), now],
		),
	);
	if (inserted.rows[0]) return { state: inserted.rows[0].state, created: true };
	const existing = await database().query<{ state: JobState }>(
		"select state from background_job where id = $1",
		[job.id],
	);
	return { state: existing.rows[0]?.state ?? "queued", created: false };
}

type ClaimRow = {
	id: string;
	kind: string;
	payload: unknown;
	attempts: number;
	interruptions: number;
	previous: "queued" | "running";
};

/**
 * Takes due jobs: queued with run_at reached, or running with a lapsed lease
 * (the run was cut off). `skip locked` means two claimers never take the same
 * row; the lease token fences the loser of any later race. `id` limits the
 * claim to one job (the invocation that just admitted it).
 */
export async function claimJobs(options: {
	now?: Date;
	limit: number;
	id?: string;
	leaseMs?: number;
}): Promise<ClaimedJob[]> {
	const now = options.now ?? new Date();
	const leaseToken = randomUUID();
	const result = await database().query<ClaimRow>(
		`with due as (
		   select id, state as previous from background_job
		   where ($1::uuid is null or id = $1::uuid)
		     and ((state = 'queued' and run_at <= $2)
		       or (state = 'running' and lease_until < $2))
		   order by run_at
		   limit $3
		   for update skip locked
		 )
		 update background_job j
		 set state = 'running',
		     lease_until = $2::timestamptz + $4 * interval '1 millisecond',
		     lease_token = $5,
		     interruptions = j.interruptions + case when due.previous = 'running' then 1 else 0 end,
		     updated_at = $2
		 from due
		 where j.id = due.id
		 returning j.id, j.kind, j.payload, j.attempts, j.interruptions, due.previous`,
		[
			options.id ?? null,
			now,
			options.limit,
			options.leaseMs ?? JOB_LEASE_MS,
			leaseToken,
		],
	);
	return result.rows.map((row) => ({ ...row, leaseToken }));
}

/** Keeps a running job's lease; false when it was lost (another runner took the job). */
export async function renewJobLease(
	claim: Pick<ClaimedJob, "id" | "leaseToken">,
	now: Date = new Date(),
	leaseMs = JOB_LEASE_MS,
): Promise<boolean> {
	const result = await database().query(
		`update background_job
		 set lease_until = $2::timestamptz + $3 * interval '1 millisecond'
		 where id = $1 and state = 'running' and lease_token = $4`,
		[claim.id, now, leaseMs, claim.leaseToken],
	);
	return result.rowCount === 1;
}

/** Ends the job. Only the lease holder can: a run whose lease lapsed writes nothing. */
export async function finishJob(
	claim: Pick<ClaimedJob, "id" | "leaseToken">,
	state: "done" | "failed",
	error: string | null = null,
	now: Date = new Date(),
): Promise<boolean> {
	const result = await database().query(
		`update background_job
		 set state = $3, error = $4, lease_until = null, lease_token = null, updated_at = $2
		 where id = $1 and state = 'running' and lease_token = $5`,
		[claim.id, now, state, error, claim.leaseToken],
	);
	return result.rowCount === 1;
}

/** Puts a held job back to wait until `runAt`, with its attempt and interruption counts. */
export async function requeueJob(
	claim: Pick<ClaimedJob, "id" | "leaseToken">,
	options: {
		runAt: Date;
		attempts: number;
		interruptions: number;
		now?: Date;
	},
): Promise<boolean> {
	const result = await database().query(
		`update background_job
		 set state = 'queued', run_at = $2, attempts = $3, interruptions = $4,
		     lease_until = null, lease_token = null, updated_at = $5
		 where id = $1 and state = 'running' and lease_token = $6`,
		[
			claim.id,
			options.runAt,
			options.attempts,
			options.interruptions,
			options.now ?? new Date(),
			claim.leaseToken,
		],
	);
	return result.rowCount === 1;
}

/** Removes records finished or failed more than a week ago. */
export async function deleteExpiredJobs(
	now: Date = new Date(),
): Promise<number> {
	const result = await database().query(
		`delete from background_job
		 where state in ('done', 'failed') and updated_at < $1`,
		[new Date(now.getTime() - JOB_RECORD_RETENTION_MS)],
	);
	return result.rowCount ?? 0;
}
