import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { migrationPlan } from "../scripts/db-migrate-plan";

describe("how a migration file is run", () => {
	it("runs an ordinary file as one string in a transaction", () => {
		const sql = "set local lock_timeout = '5s';\nalter table t add column c int;";
		expect(migrationPlan(sql)).toEqual({
			transactional: true,
			statements: [sql],
		});
	});

	it("splits a no-transaction file into its statements, dropping comments", () => {
		const plan = migrationPlan(
			"-- migrate:no-transaction\n-- why\ndrop index concurrently if exists a;\ncreate index concurrently if not exists a\n  on t(x) where y = 1;\n",
		);
		expect(plan.transactional).toBe(false);
		expect(plan.statements).toEqual([
			"drop index concurrently if exists a;",
			"create index concurrently if not exists a\n  on t(x) where y = 1;",
		]);
	});

	it("refuses a no-transaction file that ends mid-statement", () => {
		expect(() =>
			migrationPlan("-- migrate:no-transaction\ncreate index concurrently a"),
		).toThrow(/semicolon/);
	});

	it("the committed queue-index migration is a no-transaction file of two statements", () => {
		const plan = migrationPlan(
			fs.readFileSync(
				"supabase/migrations/20261121200200_local_devices_queue_index.sql",
				"utf8",
			),
		);
		expect(plan.transactional).toBe(false);
		expect(plan.statements).toHaveLength(2);
		for (const s of plan.statements) expect(s).toMatch(/concurrently/);
	});

	it("every CONCURRENTLY statement in a migration is in a no-transaction file", () => {
		for (const file of fs.readdirSync("supabase/migrations")) {
			const sql = fs.readFileSync(`supabase/migrations/${file}`, "utf8");
			const code = sql
				.split("\n")
				.filter((l) => !l.trim().startsWith("--"))
				.join("\n");
			if (/\bconcurrently\b/i.test(code))
				expect(migrationPlan(sql).transactional, file).toBe(false);
		}
	});
});
