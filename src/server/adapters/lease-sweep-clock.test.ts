import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	cancelApiTurn,
	expireApiTurnLeases,
	handClaimedApiTurnToObject,
	releaseClaimedApiTurn,
} from "./api-turns";
import { LOCAL_DEVICE_COLUMNS_SQL } from "./test-local-device-columns";
import { ensureTranscriptSchema } from "./transcript-test-schema";

/**
 * The lease sweep against the database clock (TURN-04/05 in
 * docs/invariants/turn-lifecycle.md on branch ytimesy/implicit-invariants-17be4a).
 * Every lease predicate compares heartbeat_at with now(), and now() is the
 * transaction's start time. So the clock moving on between two statements is
 * the same as the heartbeat ageing between them when they are separate
 * transactions, and the same as nothing when they share one transaction.
 * The harness simulates exactly that: right after a chosen lease statement
 * of the sweep, the clock moves 2 s on. Outside a transaction that ages the
 * heartbeat at once; inside one the ageing waits for the commit.
 */
const holder = vi.hoisted(() => ({
	query: vi.fn(),
	connect: vi.fn(),
}));
vi.mock("./database", () => ({ database: () => holder }));
vi.mock("./conversation-progress-wake", () => ({
	wakeConversationProgress: vi.fn(async () => {}),
}));
vi.mock("../services/turn-analytics", () => ({
	captureTurnStarted: vi.fn(),
	captureTurnFinished: vi.fn(),
}));

let db: PGlite;
const chat = randomUUID();
/** The clock moves on after this many lease statements of the sweep (0: never). */
let clockMovesAfterLeaseStatement = 0;
let inTransaction = false;
let clockOwed = false;

async function moveClock() {
	await db.query(
		"update api_turn set heartbeat_at=heartbeat_at-interval '2 seconds'",
	);
}
/** The clock moves on once the chosen lease statement has run. */
async function afterStatement() {
	if (clockMovesAfterLeaseStatement === 0) return;
	clockMovesAfterLeaseStatement -= 1;
	if (clockMovesAfterLeaseStatement > 0) return;
	if (inTransaction) clockOwed = true;
	else await moveClock();
}
/** A statement that compares a lease with the clock (the requeue, the stop settlement, the failing update). */
const readsLease = (sql: string) => /heartbeat_at\s*</.test(sql);
async function run(sql: string, values?: unknown[]) {
	const result = await db.query(sql, values);
	return { ...result, rowCount: result.affectedRows ?? result.rows.length };
}

beforeEach(async () => {
	vi.spyOn(console, "info").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
	db = new PGlite();
	await db.exec(`
	 create table agent_session(content_home text not null default 'account', id uuid primary key,user_id text,harness text,parent_session_id uuid,task_access text,task_state text,turn_status text,items jsonb not null default '[]',items_rev bigint not null default 0,updated_at timestamptz);
	 create table api_turn(content_home text not null default 'account', id uuid primary key,session_id uuid not null,user_id text not null,state text not null,messages jsonb not null default '[]',items jsonb not null default '[]',cancel_requested boolean not null default false,lease_id uuid,heartbeat_at timestamptz,executor text not null default 'node',run_attempts int not null default 0,connection_id uuid,connection_revision text,created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default now());`);
	await db.exec(LOCAL_DEVICE_COLUMNS_SQL);
	clockMovesAfterLeaseStatement = 0;
	inTransaction = false;
	clockOwed = false;
	await ensureTranscriptSchema(db);
	holder.query.mockImplementation(async (sql: string, values?: unknown[]) => {
		const result = await run(sql, values);
		if (readsLease(sql)) await afterStatement();
		return result;
	});
	holder.connect.mockImplementation(async () => ({
		query: async (sql: string, values?: unknown[]) => {
			if (sql === "begin") inTransaction = true;
			const result = await run(sql, values);
			if (sql === "commit" || sql === "rollback") {
				inTransaction = false;
				if (clockOwed) {
					clockOwed = false;
					await moveClock();
				}
			} else if (readsLease(sql)) await afterStatement();
			return result;
		},
		release: () => {},
	}));
	await db.query(
		"insert into agent_session(id,user_id,harness,turn_status) values($1,'alice','api','running')",
		[chat],
	);
});
afterEach(async () => {
	vi.restoreAllMocks();
	await db.close();
});

async function boxTurnRenewed44sAgo(stopRequested: boolean) {
	await db.query(
		`insert into api_turn(id,session_id,user_id,state,lease_id,heartbeat_at,executor,cancel_requested)
		 values($1,$2,'alice','running',$3,now()-interval '44 seconds','node',$4)`,
		[randomUUID(), chat, randomUUID(), stopRequested],
	);
}
const turn = async () =>
	(
		await db.query<{ state: string; run_attempts: number }>(
			"select state,run_attempts from api_turn",
		)
	).rows[0];

it("a box turn whose lease lapses during a sweep is taken over by the next sweep, never failed", async () => {
	await boxTurnRenewed44sAgo(false);
	clockMovesAfterLeaseStatement = 1; // after the requeue
	expect(await expireApiTurnLeases()).toBe(0);
	expect((await turn())?.state).not.toBe("failed");
	await expireApiTurnLeases();
	expect(await turn()).toEqual({ state: "queued", run_attempts: 1 });
});

it("a stopped turn whose box died settles as stopped even when its lease lapses during the sweep", async () => {
	await boxTurnRenewed44sAgo(true);
	clockMovesAfterLeaseStatement = 2; // after the stop settlement
	await expireApiTurnLeases();
	await expireApiTurnLeases();
	expect((await turn())?.state).toBe("cancelled");
});

it("retries a stop settlement instead of failing the turn if settlement errors", async () => {
	await boxTurnRenewed44sAgo(true);
	await db.query(
		"update api_turn set heartbeat_at=heartbeat_at-interval '10 minutes'",
	);
	holder.connect.mockImplementationOnce(async () => ({
		query: async (sql: string, values?: unknown[]) => {
			if (sql.includes("set state='cancelled'"))
				throw new Error("stop settlement failed");
			return run(sql, values);
		},
		release: () => {},
	}));
	expect(await expireApiTurnLeases()).toBe(0);
	expect((await turn())?.state).toBe("running");
	// Never silent: a settlement that keeps failing must show in the logs.
	expect(console.warn).toHaveBeenCalledWith(
		"Lease sweep step failed; rolled back, tried again next tick.",
		{ step: "stopped_settlement", message: "stop settlement failed" },
	);
	await expireApiTurnLeases();
	expect((await turn())?.state).toBe("cancelled");
});

it("continues lease recovery if stranded-turn reassignment fails", async () => {
	await boxTurnRenewed44sAgo(false);
	await db.query(
		"update api_turn set heartbeat_at=heartbeat_at-interval '10 minutes'",
	);
	holder.connect.mockImplementationOnce(async () => ({
		query: async (sql: string, values?: unknown[]) => {
			if (sql.includes("set executor='durable-object'"))
				throw new Error("reassignment failed");
			return run(sql, values);
		},
		release: () => {},
	}));
	expect(await expireApiTurnLeases()).toBe(0);
	expect((await turn())?.state).toBe("queued");
	expect(console.warn).toHaveBeenCalledWith(
		"Lease sweep step failed; rolled back, tried again next tick.",
		{ step: "stranded_reassignment", message: "reassignment failed" },
	);
});

it("allows a later sweep after a failed one", async () => {
	const error = new Error("connection unavailable");
	holder.connect.mockRejectedValueOnce(error);
	await expect(expireApiTurnLeases()).rejects.toBe(error);
	await expect(expireApiTurnLeases()).resolves.toBe(0);
});

it("a sweep that finds another one running does nothing and rolls back, then the next sweep runs", async () => {
	await boxTurnRenewed44sAgo(false);
	await db.query(
		"update api_turn set heartbeat_at=heartbeat_at-interval '10 minutes'",
	);
	const statements: string[] = [];
	holder.connect.mockImplementationOnce(async () => ({
		query: async (sql: string) => {
			statements.push(sql);
			if (sql.includes("pg_try_advisory_xact_lock"))
				return { rows: [{ acquired: false }], rowCount: 1 };
			return { rows: [], rowCount: 0 };
		},
		release: () => {},
	}));
	expect(await expireApiTurnLeases()).toBe(0);
	expect(statements.at(-1)).toBe("rollback");
	expect(statements.some((sql) => /update api_turn/.test(sql))).toBe(false);
	expect((await turn())?.state).toBe("running");
	// The next tick takes the lock (nobody holds it) and sweeps.
	await expireApiTurnLeases();
	expect((await turn())?.state).not.toBe("running");
});

it("a lapsed turn of a chat whose content stays on its computer is failed with the state only: no requeue, no error item (local-first phase 3)", async () => {
	await db.query(
		"update agent_session set content_home='device',execution_place='device',device_folder='folder:0123456789abcdef01234567'",
	);
	await db.query(
		`insert into api_turn(id,session_id,user_id,state,lease_id,heartbeat_at,executor,content_home)
		 values($1,$2,'alice','running',$3,now()-interval '10 minutes','device','device')`,
		[randomUUID(), chat, randomUUID()],
	);
	expect(await expireApiTurnLeases()).toBe(1);
	expect(await turn()).toEqual({ state: "failed", run_attempts: 0 });
	const session = (
		await db.query<{ turn_status: string; items: unknown }>(
			"select turn_status,items from agent_session",
		)
	).rows[0];
	expect(session).toEqual({ turn_status: "failed", items: [] });
	const rows = (
		await db.query<{ n: number }>(
			"select count(*)::int as n from agent_session_item",
		)
	).rows[0];
	expect(rows?.n).toBe(0);
	// An account chat's lapsed turn still gets its visible error.
	await db.query(
		"update agent_session set content_home='account',turn_status='running',items='[]'",
	);
	await db.query(
		`insert into api_turn(id,session_id,user_id,state,lease_id,heartbeat_at,executor)
		 values($1,$2,'alice','running',$3,now()-interval '10 minutes','durable-object')`,
		[randomUUID(), chat, randomUUID()],
	);
	await expireApiTurnLeases();
	const accountItems = (
		await db.query<{ items: { kind: string }[] }>(
			"select agent_session_effective_items(agent_session) as items from agent_session",
		)
	).rows[0]?.items;
	expect(accountItems?.some((item) => item.kind === "error")).toBe(true);
});

/**
 * Production, 2026-12-13 to 12-23: a chat said "Working" for ten days. Stop
 * marks a claimed turn and leaves its end to whoever runs it; when the claim is
 * then given back, the queued turn is one no claim takes (stop was asked).
 */
for (const [name, executor, giveBack] of [
	[
		"its hand-off to the chat failed",
		"durable-object",
		(id: string, lease: string) => releaseClaimedApiTurn(id, lease),
	],
	[
		"the box gave it back",
		"node",
		(id: string, lease: string) => releaseClaimedApiTurn(id, lease, "node"),
	],
	[
		"the box handed it to the chat's object",
		"node",
		(id: string, lease: string) => handClaimedApiTurnToObject(id, lease),
	],
] as const)
	it(`a claimed turn stopped just before ${name} ends as stopped, and the chat is free`, async () => {
		const [id, lease] = [randomUUID(), randomUUID()];
		await db.query(
			`insert into api_turn(id,session_id,user_id,state,lease_id,heartbeat_at,executor)
			 values($1,$2,'alice','running',$3,now(),$4)`,
			[id, chat, lease, executor],
		);
		await cancelApiTurn("alice", chat);
		expect((await turn())?.state).toBe("running");
		expect(await giveBack(id, lease)).toBe(true);
		expect(await expireApiTurnLeases()).toBe(0);
		expect((await turn())?.state).toBe("cancelled");
		expect(
			(await db.query("select turn_status from agent_session")).rows,
		).toEqual([{ turn_status: "idle" }]);
	});

it("a turn that waits in the queue and was not stopped keeps waiting", async () => {
	await db.query(
		`insert into api_turn(id,session_id,user_id,state,executor,updated_at)
		 values($1,$2,'alice','queued','durable-object',now()-interval '1 day')`,
		[randomUUID(), chat],
	);
	await expireApiTurnLeases();
	expect((await turn())?.state).toBe("queued");
});
