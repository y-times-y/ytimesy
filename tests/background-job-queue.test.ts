import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import type { BackgroundJob } from "../src/domain/background-job";

const handlers = vi.hoisted(() => ({ deliver: vi.fn() }));
vi.mock("cloudflare:workers", () => ({
	DurableObject: class {
		constructor(
			public ctx: unknown,
			public env: unknown,
		) {}
	},
}));
vi.mock("../src/server/adapters/database-scope", () => ({
	withDatabaseScope: async (_url: string, run: () => Promise<unknown>) => run(),
}));
vi.mock("../src/server/services/background-job-delivery", () => ({
	deliverBackgroundJob: handlers.deliver,
}));

let db: PGlite;
vi.mock("../src/server/adapters/database", () => ({
	database: () => ({
		query: async (sql: string, values: unknown[] = []) => {
			const result = await db.query(sql, values);
			return { ...result, rowCount: result.affectedRows ?? result.rows.length };
		},
	}),
}));

import {
	claimJobs,
	deleteExpiredJobs,
	finishJob,
	insertJob,
	JOB_LEASE_MS,
	renewJobLease,
} from "../src/server/adapters/background-job-store";
import {
	heldJobWeight,
	tryAdmitJob,
} from "../src/server/edge/background-job-admission";
import {
	jobExecutionContext,
	withJobExecutionContext,
} from "../src/server/edge/background-job-context";
import { runClaimedJob } from "../src/server/edge/background-job-queue";
import { JobTimeLimitReached } from "../src/server/edge/background-job-time-limit";
import {
	runQueuedJobs,
	startBackgroundJob,
	startJobFromChat,
} from "../src/server/edge/background-jobs";

const env = { HYPERDRIVE: { connectionString: "fixture" } } as never;
const T0 = new Date("2026-11-30T12:00:00Z");
const later = (ms: number) => new Date(T0.getTime() + ms);

function peer(id = randomUUID()): BackgroundJob {
	return {
		id,
		kind: "peer-message",
		userId: "u",
		senderId: "s",
		recipientId: "r",
		message: "coordinate",
	};
}
const heldSends = (id = randomUUID()): BackgroundJob => ({
	id,
	kind: "held-sends",
	workspaceId: "w",
});
const maintenance = (id = randomUUID()): BackgroundJob => ({
	id,
	kind: "maintenance",
	action: "reconcile",
});

async function row(id: string) {
	return (
		await db.query<{
			state: string;
			attempts: number;
			interruptions: number;
			run_at: Date;
			error: string | null;
			lease_until: Date | null;
		}>("select * from background_job where id = $1", [id])
	).rows[0];
}
/** Claims the one job at `now` and returns the claim. */
async function claimOne(id: string, now = T0) {
	const [claim] = await claimJobs({ id, limit: 5, now });
	expect(claim).toBeDefined();
	return claim;
}

beforeAll(async () => {
	db = new PGlite();
	await db.exec(
		await readFile(
			"supabase/migrations/20261130030000_background_job.sql",
			"utf8",
		).then((sql) =>
			// Supabase roles do not exist in PGlite.
			sql.replace(/revoke all[^;]*;/, ""),
		),
	);
});
afterAll(async () => {
	await db.close();
});
beforeEach(async () => {
	vi.stubEnv("FREESTYLE_API_KEY", "fixture");
	await db.exec("delete from background_job");
});
afterEach(() => {
	vi.unstubAllEnvs();
	vi.resetAllMocks();
	expect(heldJobWeight()).toBe(0);
});

describe("admission is idempotent by job id", () => {
	it("records a job once and reports the existing state on a repeat", async () => {
		const job = peer();
		expect(await insertJob(job, T0)).toEqual({
			state: "queued",
			created: true,
		});
		expect(await insertJob(job, T0)).toEqual({
			state: "queued",
			created: false,
		});
		const count = await db.query("select 1 from background_job where id=$1", [
			job.id,
		]);
		expect(count.rows).toHaveLength(1);
	});

	it("starts a new job in the invocation's context and runs a repeat only once", async () => {
		handlers.deliver.mockResolvedValue("delivered");
		const job = peer();
		const pending: Promise<unknown>[] = [];
		const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
		await withJobExecutionContext(ctx, async () => {
			expect(await startBackgroundJob(env, job)).toBe("queued");
			// The first run may already have finished; the repeat reports whatever state exists.
			expect(["queued", "running", "done"]).toContain(
				await startBackgroundJob(env, job),
			);
		});
		expect(pending).toHaveLength(1);
		await Promise.all(pending);
		expect(handlers.deliver).toHaveBeenCalledTimes(1);
		expect((await row(job.id)).state).toBe("done");
		// A third admission, after the run: reports the state, runs nothing.
		await withJobExecutionContext(ctx, async () => {
			expect(await startBackgroundJob(env, job)).toBe("done");
		});
		expect(pending).toHaveLength(1);
	});

	it("starts a job someone waits for at once from a chat's own object, outside what the chat was doing", async () => {
		const pending: Promise<unknown>[] = [];
		const inChat = new AsyncLocalStorage<string>();
		const seen: unknown[] = [];
		handlers.deliver.mockImplementation(async () => {
			seen.push(inChat.getStore(), jobExecutionContext() !== undefined);
			return "delivered";
		});
		const job = peer();
		const chat = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
		await inChat.run("the chat's turn", () => startJobFromChat(env, job, chat));
		await Promise.all(pending);
		expect((await row(job.id)).state).toBe("done");
		// Jobs it queues itself (the woken chat's turn) start at once too.
		expect(seen).toEqual([undefined, true]);
	});

	it("leaves a chat's slower jobs to the cron: its object is billed while it is awake", async () => {
		const pending: Promise<unknown>[] = [];
		const job = maintenance();
		await startJobFromChat(env, job, {
			waitUntil: (p: Promise<unknown>) => void pending.push(p),
		});
		expect(pending).toHaveLength(0);
		expect((await row(job.id)).state).toBe("queued");
	});

	it("leaves a job without an execution context (a Durable Object caller) to the cron", async () => {
		handlers.deliver.mockResolvedValue("delivered");
		const job = peer();
		await startBackgroundJob(env, job);
		expect(handlers.deliver).not.toHaveBeenCalled();
		expect((await row(job.id)).state).toBe("queued");
		await runQueuedJobs(env);
		expect(handlers.deliver).toHaveBeenCalledTimes(1);
		expect((await row(job.id)).state).toBe("done");
	});
});

describe("claims and leases", () => {
	it("gives a job to one of two concurrent claimers", async () => {
		const job = peer();
		await insertJob(job, T0);
		const [a, b] = await Promise.all([
			claimJobs({ limit: 5, now: T0 }),
			claimJobs({ limit: 5, now: T0 }),
		]);
		expect(a.length + b.length).toBe(1);
		const state = await row(job.id);
		expect(state.state).toBe("running");
		expect(state.lease_until?.getTime()).toBe(T0.getTime() + JOB_LEASE_MS);
	});

	it("does not take a job whose run is still renewing its lease", async () => {
		const job = peer();
		await insertJob(job, T0);
		const claim = await claimOne(job.id);
		expect(await claimJobs({ limit: 5, now: later(JOB_LEASE_MS - 1) })).toEqual(
			[],
		);
		expect(await renewJobLease(claim, later(60_000))).toBe(true);
		expect(await claimJobs({ limit: 5, now: later(JOB_LEASE_MS + 1) })).toEqual(
			[],
		);
	});

	it("fences a run whose lease lapsed: it cannot finish the job", async () => {
		const job = peer();
		await insertJob(job, T0);
		const stale = await claimOne(job.id);
		const [fresh] = await claimJobs({
			limit: 5,
			now: later(JOB_LEASE_MS + 1),
		});
		expect(fresh.previous).toBe("running");
		expect(await finishJob(stale, "done", null, later(JOB_LEASE_MS + 2))).toBe(
			false,
		);
		expect(await finishJob(fresh, "done", null, later(JOB_LEASE_MS + 2))).toBe(
			true,
		);
	});

	it("does not take a job before its run_at", async () => {
		handlers.deliver.mockResolvedValue("pending");
		const job = peer();
		await insertJob(job, T0);
		await runClaimedJob(await claimOne(job.id), handlers.deliver, () => T0);
		expect(await claimJobs({ limit: 5, now: later(1_000) })).toEqual([]);
	});
});

describe("retries", () => {
	it("retries a pending peer message after its delay, keeping the count", async () => {
		handlers.deliver
			.mockResolvedValueOnce("pending")
			.mockResolvedValueOnce("delivered");
		const job = peer();
		await insertJob(job, T0);
		await runClaimedJob(await claimOne(job.id), handlers.deliver, () => T0);
		const queued = await row(job.id);
		expect(queued).toMatchObject({ state: "queued", attempts: 1 });
		expect(queued.run_at.getTime() - T0.getTime()).toBeGreaterThanOrEqual(
			15_000,
		);
		expect(await claimJobs({ limit: 5, now: later(14_000) })).toEqual([]);
		const second = await claimOne(job.id, later(16_000));
		expect(second.attempts).toBe(1);
		await runClaimedJob(second, handlers.deliver, () => later(16_000));
		expect((await row(job.id)).state).toBe("done");
		expect(handlers.deliver).toHaveBeenCalledTimes(2);
	});

	it("gives up a peer message once its delivery deadline has passed", async () => {
		handlers.deliver.mockResolvedValue("pending");
		const job = peer();
		await insertJob(job, T0);
		await db.query("update background_job set attempts = 1000 where id=$1", [
			job.id,
		]);
		await runClaimedJob(await claimOne(job.id), handlers.deliver, () => T0);
		expect(await row(job.id)).toMatchObject({
			state: "failed",
			error: "peer delivery deadline exceeded",
		});
	});

	it("does not replay uncertain side effects of a failed run", async () => {
		handlers.deliver.mockRejectedValue(new Error("uncertain edit"));
		const job: BackgroundJob = {
			id: randomUUID(),
			kind: "checkpoint",
			userId: "u",
			sessionId: "s",
		};
		await insertJob(job, T0);
		await runClaimedJob(await claimOne(job.id), handlers.deliver, () => T0);
		// The class name only, never the message.
		expect(await row(job.id)).toMatchObject({
			state: "failed",
			error: "error:Error",
		});
		expect(handlers.deliver).toHaveBeenCalledTimes(1);
	});
});

describe("interrupted runs", () => {
	async function cutOff(job: BackgroundJob, interruptions = 0) {
		await insertJob(job, T0);
		await claimOne(job.id);
		await db.query("update background_job set interruptions=$2 where id=$1", [
			job.id,
			interruptions,
		]);
		// The lease lapses with no renewal.
		return claimOne(job.id, later(JOB_LEASE_MS + 1));
	}

	it("runs a replayable kind again", async () => {
		handlers.deliver.mockResolvedValue("delivered");
		const job = peer();
		const claim = await cutOff(job);
		expect(claim).toMatchObject({ previous: "running", interruptions: 1 });
		await runClaimedJob(claim, handlers.deliver, () => later(JOB_LEASE_MS + 1));
		expect(handlers.deliver).toHaveBeenCalledTimes(1);
		expect((await row(job.id)).state).toBe("done");
	});

	it("fails closed a kind that is not safe to repeat", async () => {
		const job = heldSends();
		const claim = await cutOff(job);
		await runClaimedJob(claim, handlers.deliver, () => later(JOB_LEASE_MS + 1));
		expect(handlers.deliver).not.toHaveBeenCalled();
		expect(await row(job.id)).toMatchObject({
			state: "failed",
			error: "interrupted",
		});
	});

	it("stops replaying a job that keeps being interrupted", async () => {
		const job = peer();
		const claim = await cutOff(job, 3);
		await runClaimedJob(claim, handlers.deliver, () => later(JOB_LEASE_MS + 1));
		expect(handlers.deliver).not.toHaveBeenCalled();
		expect((await row(job.id)).state).toBe("failed");
	});

	it("treats a run past its time limit like an interrupted one", async () => {
		const limit = () => Promise.reject(new JobTimeLimitReached());
		const replayable = peer();
		await insertJob(replayable, T0);
		await runClaimedJob(await claimOne(replayable.id), limit, () => T0);
		expect(await row(replayable.id)).toMatchObject({
			state: "queued",
			interruptions: 1,
		});
		const closed = heldSends();
		await insertJob(closed, T0);
		await runClaimedJob(await claimOne(closed.id), limit, () => T0);
		expect(await row(closed.id)).toMatchObject({
			state: "failed",
			error: "time limit",
		});
	});

	it("lets the cron pick up an orphaned running job after its lease lapses", async () => {
		handlers.deliver.mockResolvedValue("delivered");
		const job = peer();
		await insertJob(job, T0);
		await claimOne(job.id, new Date(Date.now() - JOB_LEASE_MS - 5_000));
		await runQueuedJobs(env);
		expect(handlers.deliver).toHaveBeenCalledTimes(1);
		expect(await row(job.id)).toMatchObject({
			state: "done",
			interruptions: 1,
		});
	});

	it("leaves a job alone while its lease is live", async () => {
		const job = peer();
		await insertJob(job, T0);
		await claimOne(job.id, new Date());
		await runQueuedJobs(env);
		expect(handlers.deliver).not.toHaveBeenCalled();
		expect((await row(job.id)).state).toBe("running");
	});
});

describe("holds that keep the attempt count", () => {
	it("defers a memory-heavy job that does not fit the isolate's budget", async () => {
		const release = tryAdmitJob("checkpoint");
		expect(release).not.toBeNull();
		try {
			const job: BackgroundJob = {
				id: randomUUID(),
				kind: "checkpoint",
				userId: "u",
				sessionId: "s",
			};
			await insertJob(job, T0);
			await runClaimedJob(await claimOne(job.id), handlers.deliver, () => T0);
			expect(handlers.deliver).not.toHaveBeenCalled();
			const state = await row(job.id);
			expect(state).toMatchObject({ state: "queued", attempts: 0 });
			const delay = state.run_at.getTime() - T0.getTime();
			expect(delay).toBeGreaterThanOrEqual(3_000);
			expect(delay).toBeLessThan(8_000);
		} finally {
			release?.();
		}
	});

	it("holds a non-essential job while the global kill-switch is on, and runs the rest", async () => {
		handlers.deliver.mockResolvedValue("delivered");
		vi.stubEnv("YTIMESY_CF_BUDGET_GLOBAL", "pause");
		const held = maintenance();
		const essential = peer();
		await insertJob(held, T0);
		await insertJob(essential, T0);
		await runClaimedJob(await claimOne(held.id), handlers.deliver, () => T0);
		await runClaimedJob(
			await claimOne(essential.id),
			handlers.deliver,
			() => T0,
		);
		const state = await row(held.id);
		expect(state).toMatchObject({ state: "queued", attempts: 0 });
		expect(state.run_at.getTime() - T0.getTime()).toBe(30 * 60_000);
		expect(handlers.deliver).toHaveBeenCalledTimes(1);
		expect((await row(essential.id)).state).toBe("done");
		// The switch off again: it runs when its time comes.
		vi.stubEnv("YTIMESY_CF_BUDGET_GLOBAL", "off");
		await runClaimedJob(
			await claimOne(held.id, later(31 * 60_000)),
			handlers.deliver,
			() => later(31 * 60_000),
		);
		expect((await row(held.id)).state).toBe("done");
	});
});

describe("retention", () => {
	it("removes finished and failed records after a week and keeps the rest", async () => {
		const old = later(-8 * 24 * 60 * 60 * 1000);
		const recent = later(-6 * 24 * 60 * 60 * 1000);
		const ids = {
			oldDone: randomUUID(),
			oldFailed: randomUUID(),
			recentDone: randomUUID(),
			oldQueued: randomUUID(),
		};
		for (const [key, id] of Object.entries(ids)) {
			await insertJob(peer(id), old);
			const state = key.endsWith("Done")
				? "done"
				: key.endsWith("Failed")
					? "failed"
					: "queued";
			await db.query(
				"update background_job set state=$2, updated_at=$3 where id=$1",
				[id, state, key.startsWith("recent") ? recent : old],
			);
		}
		expect(await deleteExpiredJobs(T0)).toBe(2);
		const left = await db.query<{ id: string }>(
			"select id from background_job order by id",
		);
		expect(left.rows.map((r) => r.id).sort()).toEqual(
			[ids.recentDone, ids.oldQueued].sort(),
		);
	});
});
