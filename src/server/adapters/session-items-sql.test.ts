import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { sessionItemsColumn, sessionItemsSql } from "./session-items-sql";

const ON = { YTIMESY_TRANSCRIPT_TAIL: "1" };
const OFF = {};

it("with the tail off every reader's SQL is the plain column, exactly as before", () => {
	expect(sessionItemsSql("s", OFF)).toBe("s.items");
	expect(sessionItemsSql(undefined, OFF)).toBe("agent_session.items");
	expect(sessionItemsColumn("s", OFF)).toBe("items");
});

it("with the tail on they read through the effective-items function", () => {
	expect(sessionItemsSql("child", ON)).toBe(
		"agent_session_effective_items(child)",
	);
	expect(sessionItemsColumn("s", ON)).toBe(
		"agent_session_effective_items(s) as items",
	);
});

/** Every file that reads a chat's whole transcript uses the helper, so none can miss a tail. */
it("the readers of the whole transcript all go through the helper", () => {
	for (const file of [
		"agent-sessions",
		"memory-settings",
		"subagents",
		"conversation-recovery",
		"interruption-events",
		"attempt-loop-store",
		"queued-user-messages",
	])
		expect(
			readFileSync(`src/server/adapters/${file}.ts`, "utf8"),
			file,
		).toContain("./session-items-sql");
	// No bare whole-column select is left in them.
	for (const [file, bare] of [
		["subagents", '"select items from agent_session'],
		["interruption-events", '"select items from agent_session'],
		["attempt-loop-store", '"select turn_status, items from agent_session'],
		["memory-settings", '"select items,turn_status from agent_session'],
	])
		expect(
			readFileSync(`src/server/adapters/${file}.ts`, "utf8"),
		).not.toContain(bare);
});

/**
 * The readers' SQL shapes (select, type test, containment, element scan) over
 * both formats of the same chat: the whole column, and a column plus a tail.
 */
let db: PGlite;
const strip = (name: string) =>
	readFileSync(`supabase/migrations/${name}`, "utf8")
		.replace(/^revoke .*$/gm, "")
		.replace(/^alter table .* enable row level security;$/gm, "")
		.replace(/^lock table .*$/gm, "");
const item = (id: string, text: string, kind = "agentMessage") => ({
	kind,
	id,
	text,
});
const chat = [
	item("u1", "q1", "userMessage"),
	item("a1", "r1"),
	item("u2", "q2", "userMessage"),
	item("a2", "streamed answer"),
	item("a3", "more"),
];
const whole = "11111111-1111-4111-8111-111111111111";
const split = "22222222-2222-4222-8222-222222222222";

beforeEach(async () => {
	db = new PGlite();
	await db.exec(
		"create table public.agent_session(id uuid primary key, items jsonb not null default '[]', updated_at timestamptz default now());",
	);
	for (const name of [
		"20261026100000_agent_session_item.sql",
		"20261105100000_agent_session_items_rev.sql",
		"20261129240000_agent_session_items_tail.sql",
	])
		await db.exec(strip(name));
	// One chat holds everything in the column ...
	await db.query("insert into agent_session(id, items) values($1, $2::jsonb)", [
		whole,
		JSON.stringify(chat),
	]);
	// ... the other holds a stale turn in the column and the live one in the tail.
	await db.query("insert into agent_session(id, items) values($1, $2::jsonb)", [
		split,
		JSON.stringify([...chat.slice(0, 3), item("a2", "old partial")]),
	]);
	await db.query(
		"update agent_session set items_tail=$2::jsonb, items_tail_from='u2' where id=$1",
		[split, JSON.stringify(chat.slice(2))],
	);
});
afterEach(() => db.close());

it("every reader shape gives the same answer for a chat in the column and for the same chat with a tail", async () => {
	const items = sessionItemsSql("s", ON);
	const readers: Record<string, string> = {
		select: `select ${items} as v from agent_session s where s.id=$1`,
		length: `select jsonb_array_length(${items}) as v from agent_session s where s.id=$1`,
		type: `select jsonb_typeof(${items}) as v from agent_session s where s.id=$1`,
		contains: `select (${items} @> jsonb_build_array(jsonb_build_object('id','a3'))) as v from agent_session s where s.id=$1`,
		elements: `select coalesce(jsonb_agg(e.item->>'text' order by e.position),'[]'::jsonb) as v from agent_session s, jsonb_array_elements(${items}) with ordinality e(item,position) where s.id=$1`,
		returning: `update agent_session set updated_at=now() where id=$1 returning ${sessionItemsColumn("agent_session", ON)}`,
	};
	for (const [name, sql] of Object.entries(readers)) {
		const a = (await db.query<{ v: unknown; items: unknown }>(sql, [whole]))
			.rows[0];
		const b = (await db.query<{ v: unknown; items: unknown }>(sql, [split]))
			.rows[0];
		expect(JSON.stringify(b), name).toBe(JSON.stringify(a));
	}
});
