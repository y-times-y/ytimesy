import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nulSafeDatabase, resetNulSanitizedLog } from "./database-nul-guard";

const NUL = String.fromCharCode(0);
const ESCAPE = "\\u0000";

let db: PGlite;
type Call = { text: string; values?: unknown[] };
const run = (statement: string | Call, values?: unknown[]) => {
	const call: Call =
		typeof statement === "string" ? { text: statement, values } : statement;
	return db.query(call.text, call.values as never[]);
};
type Queryable = {
	query: (statement: string | Call, values?: unknown[]) => Promise<never>;
};
// A stand-in for pg's Pool: query() and connect() clients over one database.
const fakePool = () => ({
	query: (statement: string | Call, values?: unknown[]) =>
		run(statement, values),
	connect: async () => ({
		query: (statement: string | Call, values?: unknown[]) =>
			run(statement, values),
		release: () => {},
	}),
	options: { max: 2 },
});
const guarded = () =>
	nulSafeDatabase(fakePool()) as unknown as ReturnType<typeof fakePool>;

beforeEach(async () => {
	db = new PGlite();
	await db.exec("create table t (id int, doc jsonb, note text)");
	resetNulSanitizedLog();
});
afterEach(async () => {
	vi.restoreAllMocks();
	await db.close();
});

const stored = async () =>
	(await db.query<{ doc: unknown }>("select doc from t order by id")).rows;

describe("without the guard", () => {
	it("rejects a NUL escape in a nested jsonb string (22P05)", async () => {
		const error = await fakePool()
			.query("insert into t (id, doc) values (1, $1)", [
				JSON.stringify({ a: [{ out: `x${NUL}y` }] }),
			])
			.catch((cause: unknown) => cause as { code?: string });
		expect((error as { code?: string }).code).toBe("22P05");
	});
});

describe("the guarded database", () => {
	it("stores a jsonb string whose nested text carries a NUL escape", async () => {
		await guarded().query("insert into t (id, doc) values (1, $1)", [
			JSON.stringify({ a: [{ out: `x${NUL}y` }] }),
		]);
		expect(await stored()).toEqual([{ doc: { a: [{ out: "x�y" }] } }]);
	});

	it("stores an object parameter with a NUL, and an array text", async () => {
		const pool = guarded();
		await pool.query("insert into t (id, doc) values (1, $1)", [
			{ k: `a${NUL}b`, [`n${NUL}`]: 1 },
		]);
		await pool.query("insert into t (id, doc) values (2, $1::jsonb)", [
			JSON.stringify([`q${NUL}`]),
		]);
		expect(await stored()).toEqual([
			{ doc: { k: "a�b", "n�": 1 } },
			{ doc: ["q�"] },
		]);
	});

	it("handles the query-config form", async () => {
		await (guarded() as unknown as Queryable).query({
			text: "insert into t (id, doc) values (1, $1)",
			values: [JSON.stringify({ a: NUL })],
		});
		expect(await stored()).toEqual([{ doc: { a: "�" } }]);
	});

	it("replaces a raw NUL in a text parameter", async () => {
		const result = await guarded().query("select $1::text as v", [`a${NUL}b`]);
		expect((result.rows[0] as { v: string }).v).toBe("a�b");
	});

	it("leaves non-JSON text that mentions the six characters alone", async () => {
		const text = `see ${ESCAPE} in the docs`;
		const bracket = `[not json ${ESCAPE}`;
		const result = await guarded().query("select $1::text a, $2::text b", [
			text,
			bracket,
		]);
		expect(result.rows[0]).toEqual({ a: text, b: bracket });
	});

	it("leaves JSON text that merely contains the six characters unchanged", async () => {
		const doc = JSON.stringify({ note: `type ${ESCAPE} to end` });
		await guarded().query("insert into t (id, doc) values (1, $1)", [doc]);
		expect(await stored()).toEqual([
			{ doc: { note: `type ${ESCAPE} to end` } },
		]);
	});

	it("passes Buffer, Date and null through untouched", async () => {
		const seen: unknown[][] = [];
		const pool = nulSafeDatabase({
			query: async (_s: string, values: unknown[]) => seen.push(values),
		}) as unknown as { query: (s: string, v: unknown[]) => unknown };
		const buffer = Buffer.from([0, 1, 2]);
		const date = new Date(0);
		await pool.query("select 1", [buffer, date, null, 5]);
		expect(seen[0]?.[0]).toBe(buffer);
		expect(seen[0]?.[1]).toBe(date);
		expect(seen[0]?.[2]).toBeNull();
		expect(seen[0]?.[3]).toBe(5);
	});

	it("covers clients from connect() inside a transaction", async () => {
		const client = (await guarded().connect()) as unknown as Queryable & {
			release: () => void;
		};
		await client.query("begin");
		await client.query("insert into t (id, doc, note) values (1, $1, $2)", [
			JSON.stringify({ a: NUL }),
			`n${NUL}`,
		]);
		await client.query("commit");
		client.release();
		expect(await stored()).toEqual([{ doc: { a: "�" } }]);
		expect(
			(await db.query<{ note: string }>("select note from t")).rows[0]?.note,
		).toBe("n�");
	});

	it("logs the statement label and a count, never a value", async () => {
		const info = vi.spyOn(console, "info").mockImplementation(() => {});
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		await guarded().query(
			"/* turn-history append */ insert into t (id, doc) values (1, $1)",
			[JSON.stringify({ secret: `top-secret${NUL}` })],
		);
		const lines = [...info.mock.calls, ...warn.mock.calls].map((c) => c[0]);
		expect(lines).toHaveLength(1);
		expect(JSON.parse(lines[0] as string)).toEqual({
			event: "db.nul_sanitized",
			statement: "turn-history append",
			params: 1,
		});
		expect(lines[0]).not.toContain("top-secret");
	});

	it("labels an unlabelled statement from its first 40 characters, without digits or quotes", async () => {
		const info = vi.spyOn(console, "info").mockImplementation(() => {});
		await guarded().query("select 12 as n, 'secret' as s, $1::text as v", [
			NUL,
		]);
		const line = JSON.parse(info.mock.calls[0]?.[0] as string);
		expect(line.statement).toBe("select as n, as s, $::text as v");
		expect(line.statement.length).toBeLessThanOrEqual(40);
	});

	it("logs a statement label at most once a minute", async () => {
		const info = vi.spyOn(console, "info").mockImplementation(() => {});
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			const pool = guarded();
			for (let i = 0; i < 3; i += 1)
				await pool.query("/* l */ select $1::text", [NUL]);
			expect(info).toHaveBeenCalledTimes(1);
			vi.advanceTimersByTime(61_000);
			await pool.query("/* l */ select $1::text", [NUL]);
			expect(info).toHaveBeenCalledTimes(2);
			await pool.query("/* other */ select $1::text", [NUL]);
			expect(info).toHaveBeenCalledTimes(3);
		} finally {
			vi.useRealTimers();
		}
	});

	it("logs nothing when no parameter changed", async () => {
		const info = vi.spyOn(console, "info").mockImplementation(() => {});
		await guarded().query("select $1::text", ["plain"]);
		expect(info).not.toHaveBeenCalled();
	});

	it("scans a 5 MB NUL-free string without a meaningful delay", async () => {
		const big = "x".repeat(5_000_000);
		const seen: unknown[] = [];
		const pool = nulSafeDatabase({
			query: async (_s: string, values: unknown[]) => seen.push(values[0]),
		}) as unknown as { query: (s: string, v: unknown[]) => unknown };
		const start = performance.now();
		for (let i = 0; i < 10; i += 1) await pool.query("select 1", [big]);
		const each = (performance.now() - start) / 10;
		console.log(`nul guard: 5 MB clean string ${each.toFixed(2)} ms each`);
		expect(each).toBeLessThan(50);
		expect(seen[0]).toBe(big);
	});
});
