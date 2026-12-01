import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { sessionItemsColumn, sessionItemsSql } from "./session-items-sql";

it("every reader's SQL is the effective-items function", () => {
	expect(sessionItemsSql("child")).toBe("agent_session_effective_items(child)");
	expect(sessionItemsSql()).toBe(
		"agent_session_effective_items(agent_session)",
	);
	expect(sessionItemsColumn("s")).toBe(
		"agent_session_effective_items(s) as items",
	);
});

/** Every file that reads a chat's whole transcript uses the helper, so none can miss rows past the array. */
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
 * both formats of the same chat: the whole array, and a base array plus the
 * rows a send and a turn appended after it.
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
		"create table public.agent_session(id uuid primary key, waiting_on text, turn_status text, items jsonb not null default '[]', updated_at timestamptz default now());",
	);
	for (const name of [
		"20261026100000_agent_session_item.sql",
		"20261105100000_agent_session_items_rev.sql",
		"20261129240000_agent_session_items_tail.sql",
		"20261130090000_transcript_rows_source.sql",
	])
		await db.exec(strip(name));
	// One chat holds everything in the array ...
	await db.query("insert into agent_session(id, items) values($1, $2::jsonb)", [
		whole,
		JSON.stringify(chat),
	]);
	// ... the other holds the first two items as its base, and the send and the
	// turn after them as rows only.
	await db.query("insert into agent_session(id, items) values($1, $2::jsonb)", [
		split,
		JSON.stringify(chat.slice(0, 2)),
	]);
	await db.query("select agent_session_append_rows($1, $2::jsonb)", [
		split,
		JSON.stringify([chat[2]]),
	]);
	await db.query(
		"select agent_session_write_turn_rows($1, 'u2', $2::jsonb, 99)",
		[split, JSON.stringify(chat.slice(2))],
	);
});
afterEach(() => db.close());

it("every reader shape gives the same answer for a chat in the array and for the same chat with rows past its base", async () => {
	const items = sessionItemsSql("s");
	const readers: Record<string, string> = {
		select: `select ${items} as v from agent_session s where s.id=$1`,
		length: `select jsonb_array_length(${items}) as v from agent_session s where s.id=$1`,
		type: `select jsonb_typeof(${items}) as v from agent_session s where s.id=$1`,
		contains: `select (${items} @> jsonb_build_array(jsonb_build_object('id','a3'))) as v from agent_session s where s.id=$1`,
		elements: `select coalesce(jsonb_agg(e.item->>'text' order by e.position),'[]'::jsonb) as v from agent_session s, jsonb_array_elements(${items}) with ordinality e(item,position) where s.id=$1`,
		returning: `update agent_session set updated_at=now() where id=$1 returning ${sessionItemsColumn()}`,
	};
	for (const [name, sql] of Object.entries(readers)) {
		const a = (await db.query<{ v: unknown; items: unknown }>(sql, [whole]))
			.rows[0];
		const b = (await db.query<{ v: unknown; items: unknown }>(sql, [split]))
			.rows[0];
		expect(JSON.stringify(b), name).toBe(JSON.stringify(a));
	}
});

it("a writer of the whole array builds it from the effective chat and the rows follow it", async () => {
	await db.query(
		`update agent_session s set items=${sessionItemsSql("s")} || $2::jsonb where id=$1`,
		[split, JSON.stringify([item("n1", "notice", "notice")])],
	);
	const ids = (
		await db.query<{ item_id: string }>(
			"select item_id from agent_session_item where session_id=$1 order by position",
			[split],
		)
	).rows.map((row) => row.item_id);
	expect(ids).toEqual(["u1", "a1", "u2", "a2", "a3", "n1"]);
	const folded = (
		await db.query<{ items: { id: string }[]; eff: { id: string }[] }>(
			"select items, agent_session_effective_items(s) as eff from agent_session s where id=$1",
			[split],
		)
	).rows[0];
	expect(folded.items.map((entry) => entry.id)).toEqual(ids);
	expect(folded.eff).toEqual(folded.items);
});

it("a whole-array write that drops items removes the rows past the new end, the unfolded ones too", async () => {
	await db.query("update agent_session set items=$2::jsonb where id=$1", [
		split,
		JSON.stringify(chat.slice(0, 1)),
	]);
	const rows = await db.query(
		"select 1 from agent_session_item where session_id=$1",
		[split],
	);
	expect(rows.rows).toHaveLength(1);
});
