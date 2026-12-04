import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SessionItem } from "#/domain/session-item";
import { LOCAL_DEVICE_COLUMNS_SQL } from "./test-local-device-columns";

/**
 * Turns on a runner box (executor "node") in the new row shape: the edge reads
 * the turn's identity with items_from, plans the box's progress, checkpoint and
 * finalize writes against the list the box sent (boxWriteTurn), and the box's
 * history download resolves the new shape to the chat's items. Each runs the real
 * adapter functions against PGlite with the real migrations. A box turn's
 * progress must write the tail, never the chat's whole array, however long the
 * chat is.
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
	 create table public.agent_session(id uuid primary key, waiting_on text, user_id text, harness text, parent_session_id uuid, task_access text, task_state text, turn_status text, items jsonb not null default '[]', updated_at timestamptz default now());
	 create table api_turn(content_home text not null default 'account',id uuid primary key,session_id uuid not null,user_id text not null,state text not null,messages jsonb not null default '[]',items jsonb not null default '[]',cancel_requested boolean not null default false,lease_id uuid,heartbeat_at timestamptz,executor text not null default 'node',run_attempts int not null default 0,connection_id uuid,connection_revision text,base_turn_id uuid,base_version text,base_count int,failover jsonb,created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default now());`);
	await db.exec(LOCAL_DEVICE_COLUMNS_SQL);
	await db.exec(
		"alter table api_turn add column if not exists model_id text, add column if not exists connection_id uuid, add column if not exists connection_revision text, add column if not exists settings jsonb default '{}', add column if not exists failover jsonb",
	);
	for (const name of [
		"20261026100000_agent_session_item.sql",
		"20261105100000_agent_session_items_rev.sql",
		"20261129240000_agent_session_items_tail.sql",
		"20261130010000_agent_session_items_tail_enabled.sql",
		"20261130090000_transcript_rows_source.sql",
		"20261130100000_api_turn_message_rows.sql",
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

const ids = (rows: { id: string }[]) => rows.map((row) => row.id);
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

/** A running box turn in the new row shape: the chat holds u1/a1 and the turn's user message u2. */
async function boxTurn(rowItems: unknown = { from: "u2" }) {
	await db.query(
		"insert into agent_session(id, user_id, harness, turn_status, items) values($1,'alice','api','running',$2::jsonb)",
		[chat, JSON.stringify([user("u1"), item("a1", "one"), user("u2")])],
	);
	await db.query(
		`insert into api_turn(id,session_id,user_id,state,heartbeat_at,executor,lease_id,items)
		 values($1,$2,'alice','running',now(),'node',$3,$4::jsonb)`,
		[turnId, chat, lease, JSON.stringify(rowItems)],
	);
}

it("the box's identity row carries the turn's first item (items_from)", async () => {
	await boxTurn();
	const { readRunningApiTurnIdentity } = await import("./api-turns");
	const turn = await readRunningApiTurnIdentity(turnId, lease);
	expect(turn?.items_from).toBe("u2");
});

it("a box turn's progress writes rows, never the chat's whole array", async () => {
	await boxTurn();
	const { readRunningApiTurnIdentity, publishApiTurnProgress } = await import(
		"./api-turns"
	);
	const { boxWriteTurn } = await import("./turn-box-edge");
	const identity = (await readRunningApiTurnIdentity(turnId, lease)) as never;
	const before = JSON.stringify((await state()).items);
	// The box sends the whole list with every write.
	const first = [
		user("u1"),
		item("a1", "one"),
		user("u2"),
		item("a2", "partial"),
	];
	await publishApiTurnProgress(boxWriteTurn(identity, first), first);
	const second = [...first, item("a3", "more")];
	await publishApiTurnProgress(boxWriteTurn(identity, second), second);
	const after = await state();
	expect(JSON.stringify(after.items)).toBe(before);
	expect(ids(after.eff)).toEqual(["u1", "a1", "u2", "a2", "a3"]);
	const rowItems = (
		await db.query<{ items: unknown }>(
			"select items from api_turn where id=$1",
			[turnId],
		)
	).rows[0].items;
	expect(rowItems).toEqual({ from: "u2" });
});

it("a box turn's checkpoint writes rows with the model history", async () => {
	await boxTurn();
	const { readRunningApiTurnIdentity, checkpointApiTurn } = await import(
		"./api-turns"
	);
	const { boxWriteTurn } = await import("./turn-box-edge");
	const identity = (await readRunningApiTurnIdentity(turnId, lease)) as never;
	const before = JSON.stringify((await state()).items);
	const items = [user("u1"), item("a1", "one"), user("u2"), item("a2", "done")];
	await checkpointApiTurn(
		boxWriteTurn(identity, items),
		[{ role: "user", content: "q" }] as never,
		items,
	);
	const after = await state();
	expect(JSON.stringify(after.items)).toBe(before);
	expect(ids(after.eff)).toEqual(["u1", "a1", "u2", "a2"]);
	const messages = (
		await db.query<{ messages: unknown[] }>(
			"select messages from api_turn where id=$1",
			[turnId],
		)
	).rows[0].messages;
	expect(messages).toHaveLength(1);
});

it("the box's history resolves the new row shape to the chat's items, rows included", async () => {
	await boxTurn();
	await db.query(
		"select agent_session_write_turn_rows($1, 'u2', $2::jsonb, 9)",
		[chat, JSON.stringify([user("u2"), item("a2", "partial")])],
	);
	const { readRunningApiTurn } = await import("./api-turns");
	const turn = await readRunningApiTurn(turnId, lease);
	expect(Array.isArray(turn?.items)).toBe(true);
	expect(ids(turn?.items as { id: string }[])).toEqual([
		"u1",
		"a1",
		"u2",
		"a2",
	]);
});

it("a box turn's finalize writes the last rows and leaves the chat's array alone", async () => {
	await boxTurn();
	const {
		readRunningApiTurnIdentity,
		publishApiTurnProgress,
		finalizeApiTurn,
	} = await import("./api-turns");
	const { boxWriteTurn } = await import("./turn-box-edge");
	const identity = (await readRunningApiTurnIdentity(turnId, lease)) as never;
	const midway = [user("u1"), item("a1", "one"), user("u2"), item("a2", "x")];
	await publishApiTurnProgress(boxWriteTurn(identity, midway), midway);
	const done = [...midway, item("a3", "final")];
	const saved = await finalizeApiTurn(
		boxWriteTurn(identity, done),
		"completed",
		done,
		[{ role: "user", content: "q" }] as never,
	);
	expect(saved).toBe("completed");
	const after = await state();
	expect(ids(after.items)).toEqual(["u1", "a1", "u2"]);
	expect(ids(after.eff)).toEqual(["u1", "a1", "u2", "a2", "a3"]);
});

it("a box turn still in the old row shape writes as before (no items_from, whole array)", async () => {
	await boxTurn([user("u2")]);
	const { readRunningApiTurnIdentity, publishApiTurnProgress } = await import(
		"./api-turns"
	);
	const { boxWriteTurn } = await import("./turn-box-edge");
	const identity = (await readRunningApiTurnIdentity(turnId, lease)) as never;
	expect((identity as { items_from?: string }).items_from).toBeUndefined();
	const items = [user("u1"), item("a1", "one"), user("u2"), item("a2", "x")];
	await publishApiTurnProgress(boxWriteTurn(identity, items), items);
	const after = await state();
	expect(ids(after.items)).toEqual(["u1", "a1", "u2", "a2"]);
});
