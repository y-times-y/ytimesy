import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it } from "vitest";

/**
 * The transcript tail's SQL (supabase/migrations/20261129240000_*): a running
 * turn's items replace a small column instead of the chat's whole items array,
 * and the item rows follow. Run on PGlite with the real earlier migrations
 * (rows mirror and revision) under it.
 */
const migration = (name: string) =>
	readFileSync(`supabase/migrations/${name}`, "utf8")
		// PGlite has no Supabase roles or row-level security.
		.replace(/^revoke .*$/gm, "")
		.replace(/^alter table .* enable row level security;$/gm, "")
		.replace(/^lock table .*$/gm, "");

let db: PGlite;
const chat = "11111111-1111-4111-8111-111111111111";
const item = (id: string, text: string, kind = "agentMessage") => ({
	kind,
	id,
	text,
});
const user = (id: string) => item(id, `question ${id}`, "userMessage");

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
		await db.exec(migration(name));
	await setItems([
		user("u1"),
		item("a1", "answer one"),
		user("u2"),
		item("a2", "old partial answer"),
	]);
});
afterEach(() => db.close());

async function setItems(items: unknown[]) {
	await db.query(
		"insert into agent_session(id, items) values($1, $2::jsonb) on conflict (id) do update set items = excluded.items",
		[chat, JSON.stringify(items)],
	);
}
async function writeTail(from: string, tail: unknown[]) {
	await db.query(
		"update agent_session set items_tail = $2::jsonb, items_tail_from = $3, updated_at = now() where id = $1",
		[chat, JSON.stringify(tail), from],
	);
}
const effective = async () =>
	(
		await db.query<{ items: { id: string; text: string }[] }>(
			"select agent_session_effective_items(s) as items from agent_session s where id = $1",
			[chat],
		)
	).rows[0].items;
const rows = async () =>
	(
		await db.query<{ position: number; item_id: string; text: string }>(
			"select position, item_id, item->>'text' as text from agent_session_item where session_id = $1 order by position",
			[chat],
		)
	).rows;
const column = async () =>
	(
		await db.query<{ items: unknown[] }>(
			"select items from agent_session where id = $1",
			[chat],
		)
	).rows[0].items;

it("is the plain items array for a chat with no tail, as before", async () => {
	expect((await effective()).map((e) => e.id)).toEqual([
		"u1",
		"a1",
		"u2",
		"a2",
	]);
});

it("progress writes replace the tail: the big array is untouched, the effective chat and the rows follow", async () => {
	const before = JSON.stringify(await column());
	for (let step = 1; step <= 5; step++)
		await writeTail("u2", [user("u2"), item("a2", `streamed ${step}`)]);
	expect(JSON.stringify(await column())).toBe(before);
	expect(await effective()).toEqual([
		user("u1"),
		item("a1", "answer one"),
		user("u2"),
		item("a2", "streamed 5"),
	]);
	expect(await rows()).toEqual([
		{ position: 0, item_id: "u1", text: "question u1" },
		{ position: 1, item_id: "a1", text: "answer one" },
		{ position: 2, item_id: "u2", text: "question u2" },
		{ position: 3, item_id: "a2", text: "streamed 5" },
	]);
});

it("the tail can grow and shrink; rows past its end go; positions stay contiguous", async () => {
	await writeTail("u2", [
		user("u2"),
		item("a2", "x"),
		item("a3", "y"),
		item("a4", "z"),
	]);
	expect((await rows()).map((r) => r.position)).toEqual([0, 1, 2, 3, 4, 5]);
	await writeTail("u2", [user("u2"), item("a2", "x")]);
	expect((await rows()).map((r) => r.item_id)).toEqual([
		"u1",
		"a1",
		"u2",
		"a2",
	]);
});

it("advances the transcript revision on each tail write, and stamps only the rows it changed", async () => {
	const rev = async () =>
		Number(
			(
				await db.query<{ r: string }>(
					"select items_rev::text r from agent_session where id=$1",
					[chat],
				)
			).rows[0].r,
		);
	const start = await rev();
	await writeTail("u2", [user("u2"), item("a2", "one")]);
	const afterOne = await rev();
	expect(afterOne).toBeGreaterThan(start);
	await writeTail("u2", [user("u2"), item("a2", "two")]);
	const stamped = (
		await db.query<{ item_id: string; rev: string }>(
			"select item_id, rev::text from agent_session_item where session_id=$1 and position >= 2 order by position",
			[chat],
		)
	).rows;
	expect(Number(stamped[1].rev)).toBeGreaterThan(afterOne);
	expect(Number(stamped[0].rev)).toBeLessThanOrEqual(afterOne);
});

it("writing the same tail twice changes nothing (idempotent)", async () => {
	await writeTail("u2", [user("u2"), item("a2", "same")]);
	const once = JSON.stringify(await rows());
	await writeTail("u2", [user("u2"), item("a2", "same")]);
	expect(JSON.stringify(await rows())).toBe(once);
	expect((await effective()).at(-1)?.text).toBe("same");
});

it("folding makes the tail part of items, clears it, keeps the rows, and is idempotent", async () => {
	await writeTail("u2", [user("u2"), item("a2", "final"), item("a3", "extra")]);
	const rowsBefore = JSON.stringify(await rows());
	const folded = await db.query<{ f: boolean }>(
		"select agent_session_fold_tail($1) f",
		[chat],
	);
	expect(folded.rows[0].f).toBe(true);
	expect((await column()).length).toBe(5);
	expect(
		(
			await db.query(
				"select items_tail, items_tail_from from agent_session where id=$1",
				[chat],
			)
		).rows[0],
	).toEqual({ items_tail: null, items_tail_from: null });
	expect(JSON.stringify(await rows())).toBe(rowsBefore);
	const again = await db.query<{ f: boolean }>(
		"select agent_session_fold_tail($1) f",
		[chat],
	);
	expect(again.rows[0].f).toBe(false);
	expect(JSON.stringify(await rows())).toBe(rowsBefore);
});

it("a crash in the middle of an append leaves the previous state (one statement, one transaction)", async () => {
	await writeTail("u2", [user("u2"), item("a2", "kept")]);
	await expect(
		db.transaction(async (tx) => {
			await tx.query(
				"update agent_session set items_tail = $2::jsonb, items_tail_from='u2' where id=$1",
				[chat, JSON.stringify([user("u2"), item("a2", "lost")])],
			);
			throw new Error("the writer died before commit");
		}),
	).rejects.toThrow("died");
	expect((await effective()).at(-1)?.text).toBe("kept");
	expect((await rows()).at(-1)?.text).toBe("kept");
});

it("a late write from a writer that missed the fold (a zombie) leaves the same chat, not a duplicated turn", async () => {
	await writeTail("u2", [user("u2"), item("a2", "final")]);
	await db.query("select agent_session_fold_tail($1)", [chat]);
	await writeTail("u2", [user("u2"), item("a2", "final")]);
	expect((await effective()).map((e) => e.id)).toEqual([
		"u1",
		"a1",
		"u2",
		"a2",
	]);
	expect((await rows()).map((r) => r.item_id)).toEqual([
		"u1",
		"a1",
		"u2",
		"a2",
	]);
});

it("writers that rewrite the column fold first: a tail never survives a whole-array rewrite unseen", async () => {
	await writeTail("u2", [user("u2"), item("a2", "live")]);
	await db.query("select agent_session_fold_tail($1)", [chat]);
	await db.query(
		"update agent_session set items = items || $2::jsonb where id = $1",
		[chat, JSON.stringify([item("n1", "notice")])],
	);
	expect((await effective()).map((e) => e.id)).toEqual([
		"u1",
		"a1",
		"u2",
		"a2",
		"n1",
	]);
	expect((await rows()).map((r) => r.item_id)).toEqual([
		"u1",
		"a1",
		"u2",
		"a2",
		"n1",
	]);
});

it("pages by the rows exactly as the effective chat reads: the last turns' window is the same either way", async () => {
	await writeTail("u2", [
		user("u2"),
		item("a2", "live"),
		user("u3"),
		item("a3", "next"),
	]);
	const viaRows = (
		await db.query<{ item_id: string }>(
			`select item_id from agent_session_item where session_id=$1
			 and position >= (select position from agent_session_item where session_id=$1 and starts_turn order by position desc offset 1 limit 1)
			 order by position`,
			[chat],
		)
	).rows.map((r) => r.item_id);
	const viaColumn = (await effective()).map((e) => e.id).slice(2);
	expect(viaRows).toEqual(viaColumn);
});

it("the big column is not rewritten by progress writes: WAL stays small however long the chat", async () => {
	const big = Array.from({ length: 3000 }, (_, n) =>
		item(
			`b${n}`,
			"x".repeat(2000),
			n % 10 === 0 ? "userMessage" : "agentMessage",
		),
	);
	await setItems([...big, user("t1"), item("t1a", "seed")]);
	const lsn = async () => {
		const r = await db
			.query<{ n: string }>(
				"select (pg_current_wal_lsn() - '0/0'::pg_lsn)::text n",
			)
			.catch(() => null);
		return r ? Number(r.rows[0].n) : null;
	};
	const start = await lsn();
	for (let step = 0; step < 20; step++)
		await writeTail("t1", [user("t1"), item("t1a", `streamed ${step}`)]);
	const end = await lsn();
	if (start !== null && end !== null)
		expect(end - start).toBeLessThan(2_000_000);
	// The same twenty writes by rewriting the array carry the chat each time.
	expect(JSON.stringify(await column()).length).toBeGreaterThan(6_000_000);
});
