import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { expireApiTurnLeases } from "#/server/adapters/api-turns";

/**
 * TURN-04 and TURN-05 against the real sweep SQL (expireApiTurnLeases) on
 * PGlite: the witness the bounded model (turn-box-lease-model.test.ts) found,
 * replayed on the production statements. The sweep runs its requeue, its
 * stopped-turn settlement and its failing update as separate statements,
 * each with its own now(); the clock crossing the 45 s lease between two of
 * them is simulated by ageing the heartbeat right after the earlier one
 * returns (the harness of src/server/adapters/interruption-faults.test.ts).
 */
const holder = vi.hoisted(() => ({
	query: vi.fn(),
	connect: vi.fn(),
	afterStatement: null as null | ((sql: string) => Promise<void>),
}));
vi.mock("#/server/adapters/database", () => ({ database: () => holder }));
vi.mock("#/server/adapters/conversation-progress-wake", () => ({
	wakeConversationProgress: vi.fn(async () => {}),
}));
vi.mock("#/server/adapters/turn-history-mirror", () => ({
	mirrorTurnHistory: vi.fn(),
}));
vi.mock("#/server/services/turn-analytics", () => ({
	captureTurnStarted: vi.fn(),
	captureTurnFinished: vi.fn(),
}));

let db: PGlite;
const chat = randomUUID();
const turn = randomUUID();

beforeEach(async () => {
	vi.spyOn(console, "info").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
	db = new PGlite();
	await db.exec(`
	 create table agent_session(id uuid primary key,user_id text,project_id uuid,parent_session_id uuid,task_state text,task_access text,chat_role text,archived_at timestamptz,harness text,listed_model_id text,items jsonb not null default '[]',turn_status text default 'idle',items_rev bigint not null default 0,updated_at timestamptz default now());
	 create table agent_task_command_receipt(parent_session_id uuid,request_id text,status text,response jsonb);
	 create table agent_peer_inbox(id text primary key,recipient_id uuid,message text,queued_send jsonb,accepted boolean not null default false,created_at timestamptz default clock_timestamp());
	 create table api_turn(id uuid primary key,session_id uuid not null,user_id text not null,connection_id uuid,model_id text not null,connection_revision text not null,state text not null,messages jsonb not null default '[]',items jsonb not null default '[]',cancel_requested boolean not null default false,lease_id uuid,heartbeat_at timestamptz,created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default now(),idempotency_key text,executor text not null default 'node',settings jsonb,failover jsonb,training_eligible boolean not null default false,base_turn_id uuid,base_version text,base_count int,run_attempts int not null default 0,box_tool_identity text);`);
	holder.afterStatement = null;
	holder.query.mockImplementation(async (sql: string, values?: unknown[]) => {
		const result = await db.query(sql, values);
		await holder.afterStatement?.(sql);
		return { ...result, rowCount: result.affectedRows ?? result.rows.length };
	});
	await db.query(
		"insert into agent_session(id,user_id,harness,turn_status) values($1,'alice','api','running')",
		[chat],
	);
});
afterEach(async () => {
	vi.restoreAllMocks();
	await db.close();
});

/** A box turn whose box stopped renewing 44 s ago: one second short of stale. */
async function boxTurnAlmostStale(options: { stopRequested: boolean }) {
	await db.query(
		`insert into api_turn(id,session_id,user_id,model_id,connection_revision,state,lease_id,heartbeat_at,executor,cancel_requested)
		 values($1,$2,'alice','m','r','running',$3,now()-interval '44 seconds','node',$4)`,
		[turn, chat, randomUUID(), options.stopRequested],
	);
}
/** The database clock passes the 45 s lease once `statement` has run. */
function leaseLapsesAfter(statement: (sql: string) => boolean) {
	let fired = false;
	holder.afterStatement = async (sql) => {
		if (fired || !statement(sql)) return;
		fired = true;
		await db.query(
			"update api_turn set heartbeat_at=now()-interval '46 seconds'",
		);
	};
}
const row = async () =>
	(
		await db.query<{ state: string; run_attempts: number }>(
			"select state,run_attempts from api_turn",
		)
	).rows[0];
const chatErrors = async () =>
	(
		await db.query<{ items: { kind: string; message: string }[] }>(
			"select items from agent_session",
		)
	).rows[0]?.items.filter((item) => item.kind === "error") ?? [];

const isRequeue = (sql: string) => sql.includes("run_attempts=run_attempts+1");
const isStoppedSettle = (sql: string) =>
	sql.includes("state='running' and cancel_requested and heartbeat_at");

it("control: a box turn that is already stale when the sweep starts is requeued, not failed", async () => {
	await boxTurnAlmostStale({ stopRequested: false });
	await db.query(
		"update api_turn set heartbeat_at=now()-interval '46 seconds'",
	);
	expect(await expireApiTurnLeases()).toBe(0);
	expect(await row()).toEqual({ state: "queued", run_attempts: 1 });
});

it("TURN-04 counterexample: the lease lapses between the requeue and the failing update, so a turn with 10 takeovers left fails", async () => {
	await boxTurnAlmostStale({ stopRequested: false });
	leaseLapsesAfter(isRequeue);
	expect(await expireApiTurnLeases()).toBe(1);
	expect(await row()).toEqual({ state: "failed", run_attempts: 0 });
	expect((await chatErrors()).map((e) => e.message)).toEqual([
		expect.stringMatching(/^The worker disconnected/),
	]);
});

it("TURN-05 counterexample: a stopped turn whose box died shows 'worker disconnected' when the lease lapses after the stop settlement", async () => {
	await boxTurnAlmostStale({ stopRequested: true });
	leaseLapsesAfter(isStoppedSettle);
	expect(await expireApiTurnLeases()).toBe(1);
	expect((await row())?.state).toBe("failed");
	expect((await chatErrors()).map((e) => e.message)).toEqual([
		expect.stringMatching(/^The worker disconnected/),
	]);
});
