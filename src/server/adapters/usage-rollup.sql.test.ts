import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/**
 * The usage rollup against a real Postgres engine (PGlite) with the real
 * usage_daily migration: a turn on the person's computer counts as usage like
 * a cloud turn, and the rollup writes nothing an allowance or window reads.
 */
const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("./database", () => ({
	database: () => ({
		query: (sql: string, values?: unknown[]) =>
			(holder.db as PGlite).query(sql, values),
	}),
}));

const { recordTurnUsage, readUsageDaily } = await import("./usage-rollup");

let db: PGlite;
const session = randomUUID();
const fact = {
	inputTokens: 100,
	outputTokens: 20,
	cacheReadTokens: 40,
	known: true,
};

beforeEach(async () => {
	db = new PGlite();
	holder.db = db;
	// Only the tables the rollup may touch: a write to any limit or window
	// table (infrastructure_usage and the like) would fail the test.
	await db.exec(`
	 create table auth_user(id text primary key);
	 create table project(id uuid primary key, full_name text);
	 create table test_session_event(action text);
	 create table agent_session(id uuid primary key, project_id uuid, chat_role text);
	 create table api_turn(id uuid primary key, session_id uuid, user_id text, executor text, connection_id uuid, created_at timestamptz default now());
	 create table model_connection(id uuid primary key, provider text);
	 insert into auth_user values('alice');`);
	await db.exec(
		fs
			.readFileSync(
				"supabase/migrations/20261125140000_usage_daily.sql",
				"utf8",
			)
			.split("alter table usage_daily enable")[0] ?? "",
	);
	await db.query("insert into agent_session values($1,null,null)", [session]);
});
afterEach(() => db.close());

const addTurn = async (executor: string) => {
	const id = randomUUID();
	await db.query(
		"insert into api_turn(id,session_id,user_id,executor) values($1,$2,'alice',$3)",
		[id, session, executor],
	);
	return id;
};

it("counts a computer turn and a cloud turn as one history", async () => {
	await recordTurnUsage(await addTurn("device"), "gpt-5.5", fact);
	await recordTurnUsage(await addTurn("box"), "gpt-5.5", fact);
	const rows = await readUsageDaily("alice", "2000-01-01");
	expect(rows).toHaveLength(1);
	expect(rows[0]).toMatchObject({
		turns: 2,
		inputTokens: 200,
		outputTokens: 40,
		cacheReadTokens: 80,
	});
});

it("counts a computer turn once, and one with no counts as unknown", async () => {
	const id = await addTurn("device");
	await recordTurnUsage(id, "gpt-5.5", fact);
	await recordTurnUsage(id, "gpt-5.5", fact);
	await recordTurnUsage(await addTurn("device"), "gpt-5.5", {
		...fact,
		known: false,
	});
	const [row] = await readUsageDaily("alice", "2000-01-01");
	expect(row).toMatchObject({ turns: 2, unknownTurns: 1, inputTokens: 100 });
});

it("writes only usage history, never an allowance or window", async () => {
	const id = await addTurn("device");
	const query = vi.spyOn(db, "query");
	await recordTurnUsage(id, "gpt-5.5", fact);
	const tables = query.mock.calls
		.map((c) => String(c[0]))
		.join(" ")
		.match(/insert into\s+\w+/g);
	expect(new Set(tables)).toEqual(
		new Set(["insert into usage_turn_counted", "insert into usage_daily"]),
	);
});
