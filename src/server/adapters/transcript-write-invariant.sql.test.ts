import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";

/**
 * THE INVARIANT (docs/transcript-storage.md): the bytes written for one
 * transcript append or progress update depend on the data written, not on
 * how long the chat already is. Measured as WAL on PGlite with the real
 * migrations, appending to chats of 10, 1,000 and 100,000 items.
 *
 *  - legacy: the production statement that rebuilds `agent_session.items`
 *    from the chat's earlier items on every write. It FAILS the invariant
 *    (asserted below as the reason for this work, so the test notices if the
 *    legacy path is ever fixed or the measurement stops working).
 *  - tail:  a running turn's items replace `items_tail` (stage 1).
 *  - rows:  agent_session_append_items upserts only the changed rows.
 */
const migration = (name: string) =>
	readFileSync(`supabase/migrations/${name}`, "utf8")
		.replace(/^revoke .*$/gm, "")
		.replace(/^alter table .* enable row level security;$/gm, "")
		.replace(/^lock table .*$/gm, "");

const SIZES = [10, 1_000, 100_000] as const;
const WRITES = 12;
let db: PGlite;
const chatOf = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const item = (id: string, text: string, kind = "agentMessage") => ({
	kind,
	id,
	text,
});

beforeAll(async () => {
	db = new PGlite();
	await db.exec(
		"create table public.agent_session(id uuid primary key, items jsonb not null default '[]', updated_at timestamptz default now());",
	);
	for (const name of [
		"20261026100000_agent_session_item.sql",
		"20261105100000_agent_session_items_rev.sql",
		"20261129240000_agent_session_items_tail.sql",
		"20261130000000_agent_session_append_items.sql",
	])
		await db.exec(migration(name));
	for (const n of SIZES) {
		// A chat of n items, as the column and as the mirrored rows (what the trigger writes).
		await db.query(
			`insert into agent_session(id, items)
			 select $1, jsonb_agg(jsonb_build_object('kind', case when g % 10 = 0 then 'userMessage' else 'agentMessage' end, 'id', 'i' || g, 'text', repeat('x', 150)) order by g)
			 from generate_series(0, $2 - 1) g`,
			[chatOf(n), n],
		);
		// The turn that will stream: its user message is the chat's last item.
		await db.query(
			"update agent_session set items = items || $2::jsonb where id = $1",
			[
				chatOf(n),
				JSON.stringify([item("turn-user", "question", "userMessage")]),
			],
		);
	}
}, 240_000);
afterAll(() => db.close());

const lsn = async () =>
	Number(
		(
			await db.query<{ n: string }>(
				"select (pg_current_wal_lsn() - '0/0'::pg_lsn)::text n",
			)
		).rows[0].n,
	);

/** WAL bytes per write for `write(n, step)`, over WRITES streaming updates of one turn. */
async function walPerWrite(
	n: number,
	write: (n: number, step: number) => Promise<unknown>,
) {
	await write(n, 0); // warm: first write of the turn (the page images are the first touch)
	await db.exec("checkpoint");
	const start = await lsn();
	for (let step = 1; step <= WRITES; step++) await write(n, step);
	return ((await lsn()) - start) / WRITES;
}

const turnItems = (step: number) => [
	item("turn-user", "question", "userMessage"),
	item(
		"turn-a",
		`streamed answer, ${step} chunks so far ${"y".repeat(step * 40)}`,
	),
];

const legacy = (n: number, step: number) =>
	db.query(
		`update agent_session set items = (select coalesce(jsonb_agg(e order by o),'[]'::jsonb) from jsonb_array_elements(items) with ordinality x(e,o)
		   where o < coalesce((select y.o from jsonb_array_elements(items) with ordinality y(e,o) where y.e->>'id'='turn-user'), jsonb_array_length(items)+1)) || $2::jsonb
		 where id = $1`,
		[chatOf(n), JSON.stringify(turnItems(step))],
	);
const tail = (n: number, step: number) =>
	db.query(
		"update agent_session set items_tail = $2::jsonb, items_tail_from = 'turn-user' where id = $1",
		[chatOf(n), JSON.stringify(turnItems(step))],
	);
const rows = (n: number, step: number) =>
	db.query("select agent_session_append_items($1, $2, $3::jsonb)", [
		chatOf(n),
		n, // the turn's first item sits at position n
		JSON.stringify(turnItems(step)),
	]);

it("legacy whole-array rewrites grow with the chat (why this work exists)", async () => {
	const bytes = [] as number[];
	for (const n of SIZES) bytes.push(await walPerWrite(n, legacy));
	console.info(
		"WAL bytes per progress write, legacy rewrite",
		SIZES,
		bytes.map(Math.round),
	);
	expect(bytes[2] / bytes[0]).toBeGreaterThan(50);
}, 240_000);

it.each([
	["tail column", tail],
	["appended rows", rows],
] as const)(
	"%s: bytes per progress write are independent of chat length",
	async (_name, write) => {
		const bytes = [] as number[];
		for (const n of SIZES) bytes.push(await walPerWrite(n, write));
		console.info(
			`WAL bytes per progress write, ${_name}`,
			SIZES,
			bytes.map(Math.round),
		);
		// A 10,000x longer chat costs no more than ~1.5x (index depth), and always under 64 KB.
		expect(bytes[2]).toBeLessThan(bytes[0] * 1.5 + 2_000);
		for (const b of bytes) expect(b).toBeLessThan(65_536);
	},
	240_000,
);
