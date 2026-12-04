import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SessionItem } from "#/domain/session-item";

/**
 * The writers of a chat's whole transcript while a turn's items are rows past
 * the array (supabase/migrations/20261130090000_*): a stale-turn sweep, a
 * failed turn, a replaced card, an idle compare-and-set, and a turn's progress
 * writes. Each runs the real adapter function against PGlite with the real
 * migrations. None may lose the turn's rows, duplicate an item, or leave rows
 * past a newer array.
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

const migration = (name: string) =>
	readFileSync(`supabase/migrations/${name}`, "utf8")
		.replace(/^revoke .*$/gm, "")
		.replace(/^alter table .* enable row level security;$/gm, "")
		.replace(/^lock table .*$/gm, "");

let db: PGlite;
const chat = "11111111-1111-4111-8111-111111111111";
const turnId = "22222222-2222-4222-8222-222222222222";
const lease = "33333333-3333-4333-8333-333333333333";
const item = (id: string, text: string, kind = "agentMessage") =>
	({ kind, id, text }) as unknown as SessionItem;
const user = (id: string) => item(id, `question ${id}`, "userMessage");

async function run(sql: string, values?: unknown[]) {
	const result = await db.query(sql, values);
	return { ...result, rowCount: result.affectedRows ?? result.rows.length };
}

beforeEach(async () => {
	vi.spyOn(console, "info").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
	db = new PGlite();
	await db.exec(`
	 create table public.agent_session(content_home text not null default 'account', id uuid primary key, waiting_on text, user_id text, harness text, parent_session_id uuid, task_access text, task_state text, turn_status text, items jsonb not null default '[]', updated_at timestamptz default now());
	 create table api_turn(content_home text not null default 'account', id uuid primary key,session_id uuid not null,user_id text not null,state text not null,messages jsonb not null default '[]',items jsonb not null default '[]',cancel_requested boolean not null default false,lease_id uuid,heartbeat_at timestamptz,executor text not null default 'node',run_attempts int not null default 0,connection_id uuid,connection_revision text,base_turn_id uuid,base_version text,base_count int,failover jsonb,created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default now());`);
	for (const name of [
		"20261026100000_agent_session_item.sql",
		"20261105100000_agent_session_items_rev.sql",
		"20261129240000_agent_session_items_tail.sql",
		"20261130010000_agent_session_items_tail_enabled.sql",
		"20261130090000_transcript_rows_source.sql",
	])
		await db.exec(migration(name));
	holder.query.mockImplementation(run);
	holder.connect.mockImplementation(async () => ({
		query: run,
		release: () => {},
	}));
});
afterEach(async () => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	await db.close();
});

/** A chat mid-turn: u1/a1 settled, u2's turn writing rows past the array (a2 partial, a3 new). */
async function chatWithLiveTail(turnStatus = "running") {
	await db.query(
		"insert into agent_session(id, user_id, harness, turn_status, items) values($1,'alice','api',$2,$3::jsonb)",
		[
			chat,
			turnStatus,
			JSON.stringify([user("u1"), item("a1", "one"), user("u2")]),
		],
	);
	await db.query(
		"select agent_session_write_turn_rows($1, 'u2', $2::jsonb, 5)",
		[
			chat,
			JSON.stringify([user("u2"), item("a2", "partial"), item("a3", "new")]),
		],
	);
}
const state = async () =>
	(
		await db.query<{
			items: { id: string }[];
			eff: { id: string }[];
		}>(
			"select items, agent_session_effective_items(s) as eff from agent_session s where id=$1",
			[chat],
		)
	).rows[0];
const ids = (list: { id: string }[]) => list.map((entry) => entry.id);
const rowIds = async () =>
	(
		await db.query<{ item_id: string }>(
			"select item_id from agent_session_item where session_id=$1 order by position",
			[chat],
		)
	).rows.map((row) => row.item_id);

it("the stale-turn sweep keeps the turn's rows, appends its error once and folds them into the array", async () => {
	await chatWithLiveTail();
	await db.query(
		`insert into api_turn(id,session_id,user_id,state,heartbeat_at,executor,lease_id,items)
		 values($1,$2,'alice','running',now()-interval '1 hour','node',$3,'{"from":"u2"}')`,
		[turnId, chat, lease],
	);
	const { expireApiTurnLeases } = await import("./api-turns");
	// A Durable Object turn (no takeover): it is failed, not requeued.
	await db.query("update api_turn set executor='durable-object'");
	expect(await expireApiTurnLeases()).toBe(1);
	const after = await state();
	const expected = ["u1", "a1", "u2", "a2", "a3", `${turnId}:lost`];
	expect(ids(after.items)).toEqual(expected);
	expect(ids(after.eff)).toEqual(expected);
	expect(await rowIds()).toEqual(expected);
});

it("a failed (abandoned) turn folds the rows too", async () => {
	await chatWithLiveTail();
	await db.query(
		`insert into api_turn(id,session_id,user_id,state,heartbeat_at,executor,lease_id,items)
		 values($1,$2,'alice','running',now(),'node',$3,'{"from":"u2"}')`,
		[turnId, chat, lease],
	);
	const { abandonApiTurn } = await import("./api-turns");
	await abandonApiTurn(turnId, lease);
	const after = await state();
	expect(ids(after.items)).toEqual([
		"u1",
		"a1",
		"u2",
		"a2",
		"a3",
		`${turnId}:lost`,
	]);
	expect(ids(after.eff)).toEqual(ids(after.items));
});

it("replacing a settled card keeps the turn's rows items", async () => {
	await chatWithLiveTail();
	await db.query(
		`insert into api_turn(id,session_id,user_id,state,heartbeat_at,executor,lease_id,items)
		 values($1,$2,'alice','completed',now(),'node',$3,$4::jsonb)`,
		[turnId, chat, lease, JSON.stringify([user("u1"), item("a1", "one")])],
	);
	const { replaceSettledTurnItem } = await import("./api-turns");
	expect(
		await replaceSettledTurnItem(
			{ id: turnId, session_id: chat, user_id: "alice" },
			"a1",
			item("a1", "closed card"),
		),
	).toBe(true);
	const after = await state();
	expect(after.eff).toEqual([
		user("u1"),
		item("a1", "closed card"),
		user("u2"),
		item("a2", "partial"),
		item("a3", "new"),
	]);
	expect(ids(after.items)).toEqual(["u1", "a1", "u2", "a2", "a3"]);
});

it("an idle compare-and-set matches the effective chat, not the bare array", async () => {
	await chatWithLiveTail("idle");
	const { replaceIdleSessionItems } = await import(
		"./background-command-sessions"
	);
	const expected = (await state()).eff;
	const next = [...(expected as unknown as SessionItem[]), item("a4", "later")];
	// A stale expectation (the bare column, without the rows) must not match.
	expect(
		await replaceIdleSessionItems("alice", chat, (await state()).items, next),
	).toBe(false);
	expect(await replaceIdleSessionItems("alice", chat, expected, next)).toBe(
		true,
	);
	const after = await state();
	expect(ids(after.items)).toEqual(["u1", "a1", "u2", "a2", "a3", "a4"]);
	expect(await rowIds()).toEqual(["u1", "a1", "u2", "a2", "a3", "a4"]);
});

async function runningTurn() {
	await db.query(
		"insert into agent_session(id, user_id, harness, turn_status, items) values($1,'alice','api','running',$2::jsonb)",
		[chat, JSON.stringify([user("u1"), item("a1", "one"), user("u2")])],
	);
	await db.query(
		`insert into api_turn(id,session_id,user_id,state,heartbeat_at,executor,lease_id,items)
		 values($1,$2,'alice','running',now(),'node',$3,'{"from":"u2"}')`,
		[turnId, chat, lease],
	);
	return {
		id: turnId,
		lease_id: lease,
		session_id: chat,
		user_id: "alice",
		items: [user("u1"), item("a1", "one"), user("u2")],
		items_from: "u2",
	};
}

it("progress writes are rows: the chat's array is untouched, whatever the chat's length", async () => {
	const turn = await runningTurn();
	const { publishApiTurnProgress } = await import("./api-turns");
	const items = [...turn.items, item("a2", "streaming")];
	const before = JSON.stringify((await state()).items);
	await publishApiTurnProgress(turn as never, items);
	const turn2 = { ...turn, items: [...items] };
	await publishApiTurnProgress(turn2 as never, [...items, item("a3", "more")]);
	const s = await state();
	expect(JSON.stringify(s.items)).toBe(before);
	expect(ids(s.eff)).toEqual(["u1", "a1", "u2", "a2", "a3"]);
	expect(await rowIds()).toEqual(["u1", "a1", "u2", "a2", "a3"]);
});

it("a write that changed an earlier item sends the whole chat: the array becomes it and the rows follow", async () => {
	const turn = await runningTurn();
	const { publishApiTurnProgress } = await import("./api-turns");
	await publishApiTurnProgress(turn as never, [
		...turn.items,
		item("a2", "rows write"),
	]);
	expect(ids((await state()).eff)).toEqual(["u1", "a1", "u2", "a2"]);
	// An earlier item changed in memory: the whole chat goes out instead.
	const changed = [
		user("u1"),
		item("a1", "ONE EDITED"),
		user("u2"),
		item("a2", "rows write"),
		item("a3", "x"),
	];
	await publishApiTurnProgress(
		{ ...turn, items: [...turn.items] } as never,
		changed,
	);
	const after = await state();
	expect(after.eff).toEqual(changed);
	expect(after.items).toEqual(changed);
	expect(await rowIds()).toEqual(["u1", "a1", "u2", "a2", "a3"]);
});

it("a whole-array write in the middle of a turn: the turn's next writes win, even when they drop an item", async () => {
	const turn = await runningTurn();
	const { publishApiTurnProgress, replaceSettledTurnItem, finalizeApiTurn } =
		await import("./api-turns");
	const mid = [...turn.items, item("a2", "first"), item("a3", "second")];
	await publishApiTurnProgress(turn as never, mid);
	// A card of the settled history closes now: the whole array is rewritten
	// from the effective chat, the turn's items so far included.
	await db.query(
		`insert into api_turn(id,session_id,user_id,state,heartbeat_at,executor,items)
		 values(gen_random_uuid(),$1,'alice','completed',now(),'node',$2::jsonb)`,
		[chat, JSON.stringify([user("u1"), item("a1", "one")])],
	);
	expect(
		await replaceSettledTurnItem(
			{ id: turnId, session_id: chat, user_id: "alice" },
			"a1",
			item("a1", "closed"),
		),
	).toBe(true);
	let s = await state();
	expect(ids(s.items)).toEqual(["u1", "a1", "u2", "a2", "a3"]);
	// The turn goes on: a2 changes, a3 is gone, a4 is new.
	const next = [
		...turn.items,
		item("a2", "first, more text"),
		item("a4", "third"),
	];
	await publishApiTurnProgress({ ...turn, items: [...mid] } as never, next);
	s = await state();
	expect(s.eff).toEqual([
		user("u1"),
		item("a1", "closed"),
		user("u2"),
		item("a2", "first, more text"),
		item("a4", "third"),
	]);
	expect(await rowIds()).toEqual(["u1", "a1", "u2", "a2", "a4"]);
	// And it settles on top of that.
	const done = [...next, item("a5", "final")];
	await finalizeApiTurn(
		{ ...turn, items: [...next] } as never,
		"completed",
		done,
	);
	s = await state();
	expect(ids(s.eff)).toEqual(["u1", "a1", "u2", "a2", "a4", "a5"]);
	expect(await rowIds()).toEqual(["u1", "a1", "u2", "a2", "a4", "a5"]);
});
