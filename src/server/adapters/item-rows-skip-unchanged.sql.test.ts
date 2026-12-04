import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it } from "vitest";

/**
 * A progress write chooses the item rows it changes first and never touches
 * the others (supabase/migrations/20261203070000_*). `on conflict do update
 * where` locks an existing row before it tests the where, which put a row-lock
 * record (xmax set, about 60 bytes of WAL) on every unchanged item of the turn
 * on every write. A row that was not rewritten keeps xmax 0 and its revision.
 */
const migration = (name: string) =>
	readFileSync(`supabase/migrations/${name}`, "utf8")
		.replace(/^revoke .*$/gm, "")
		.replace(/^alter table .* enable row level security;$/gm, "")
		.replace(/^lock table .*$/gm, "");

const chat = "11111111-1111-4111-8111-111111111111";
let db: PGlite;

beforeEach(async () => {
	db = new PGlite();
	await db.exec(`
	 create table public.agent_session(id uuid primary key, waiting_on text, user_id text, harness text, parent_session_id uuid, task_access text, task_state text, turn_status text, items jsonb not null default '[]', updated_at timestamptz default now());`);
	for (const name of [
		"20261026100000_agent_session_item.sql",
		"20261105100000_agent_session_items_rev.sql",
		"20261129240000_agent_session_items_tail.sql",
		"20261130010000_agent_session_items_tail_enabled.sql",
		"20261130090000_transcript_rows_source.sql",
		"20261203070000_item_rows_skip_unchanged.sql",
	])
		await db.exec(migration(name));
	await db.query("insert into agent_session(id,user_id) values($1,'u')", [
		chat,
	]);
});
afterEach(() => db.close());

const item = (id: string, text: string, kind = "agentMessage") => ({
	kind,
	id,
	text,
});

type Row = {
	position: number;
	item_id: string;
	starts_turn: boolean;
	rev: string;
	xmin: string;
	xmax: string;
	text: string;
};
const rows = async () =>
	(
		await db.query<Row>(
			`select position,item_id,starts_turn,rev::text,xmin::text,xmax::text,item->>'text' as text
			 from agent_session_item where session_id=$1 order by position`,
			[chat],
		)
	).rows;

const writeRows = (fromId: string, items: unknown[], revision: number) =>
	db.query("select agent_session_write_turn_rows($1,$2,$3::jsonb,$4)", [
		chat,
		fromId,
		JSON.stringify(items),
		revision,
	]);

const turn = (n: number, last = "last") => [
	item("u1", "question", "userMessage"),
	...Array.from({ length: n }, (_, i) => item(`a${i}`, `answer ${i}`)),
	item("tail", last),
];

it("a turn's write leaves the rows it did not change alone", async () => {
	await writeRows("u1", turn(5), 1);
	const first = await rows();
	expect(first).toHaveLength(7);

	await writeRows("u1", turn(5, "last, and more"), 2);
	const second = await rows();
	expect(second).toHaveLength(7);
	for (const [index, row] of second.slice(0, 6).entries()) {
		// Not rewritten and not locked: same version, no locker, same revision.
		expect(row.xmin).toBe(first[index].xmin);
		expect(row.xmax).toBe("0");
		expect(row.rev).toBe("1");
	}
	expect(second[6]).toMatchObject({ text: "last, and more", rev: "2" });
});

it("a write that changes nothing touches no row", async () => {
	await writeRows("u1", turn(3), 1);
	const first = await rows();
	await writeRows("u1", turn(3), 2);
	expect(await rows()).toEqual(first);
});

it("rewrites a changed middle item, adds new ones and removes the ones past the end", async () => {
	await writeRows("u1", turn(4), 2);
	const changed = turn(2);
	changed[1] = item("a0", "answer 0, edited");
	await writeRows("u1", changed, 3);
	const after = await rows();
	expect(after.map((r) => r.text)).toEqual([
		"question",
		"answer 0, edited",
		"answer 1",
		"last",
	]);
	expect(after.map((r) => r.rev)).toEqual(["2", "3", "2", "3"]);
	expect(after.map((r) => r.item_id)).toEqual(["u1", "a0", "a1", "tail"]);
	expect(after[0].starts_turn).toBe(true);
	// A later write of the turn: one more item, appended.
	await writeRows("u1", [...changed, item("z", "new")], 4);
	expect((await rows()).at(-1)).toMatchObject({
		position: 4,
		item_id: "z",
		rev: "4",
	});
});

it("a turn's rows start after the chat's earlier items", async () => {
	await db.query("select agent_session_append_rows($1,$2::jsonb)", [
		chat,
		JSON.stringify([item("e0", "earlier", "userMessage"), item("e1", "reply")]),
	]);
	await writeRows("u1", turn(2), 5);
	await writeRows("u1", turn(2, "last, and more"), 6);
	const after = await rows();
	expect(after.map((r) => r.item_id)).toEqual([
		"e0",
		"e1",
		"u1",
		"a0",
		"a1",
		"tail",
	]);
	expect(after.slice(0, 5).map((r) => r.xmax)).toEqual([
		"0",
		"0",
		"0",
		"0",
		"0",
	]);
	expect(after.at(-1)?.text).toBe("last, and more");
});

it("a whole-array write rewrites only the items that differ", async () => {
	const array = [
		item("u1", "q", "userMessage"),
		item("a", "one"),
		item("b", "two"),
		item("c", "three"),
	];
	await db.query("update agent_session set items=$2::jsonb where id=$1", [
		chat,
		JSON.stringify(array),
	]);
	const first = await rows();
	const revision = (
		await db.query<{ r: string }>(
			"select items_rev::text as r from agent_session where id=$1",
			[chat],
		)
	).rows[0].r;
	await db.query("update agent_session set items=$2::jsonb where id=$1", [
		chat,
		JSON.stringify([array[0], array[1], item("b", "two, edited")]),
	]);
	const after = await rows();
	expect(after.map((r) => r.text)).toEqual(["q", "one", "two, edited"]);
	for (const index of [0, 1]) {
		expect(after[index].xmin).toBe(first[index].xmin);
		expect(after[index].xmax).toBe("0");
		expect(after[index].rev).toBe(first[index].rev);
	}
	expect(Number(after[2].rev)).toBeGreaterThan(Number(revision));
});
