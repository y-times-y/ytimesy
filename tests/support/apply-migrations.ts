import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { migrationPlan } from "../../scripts/db-migrate-plan";

const DIRECTORY = join(import.meta.dirname, "../../supabase/migrations");

/**
 * One migration file into PGlite, the way scripts/db-migrate.ts runs it: a
 * `-- migrate:no-transaction` file (CONCURRENTLY statements) goes statement by
 * statement, because a multi-statement exec is one implicit transaction.
 */
export async function applyMigrationSql(db: PGlite, sql: string) {
	const plan = migrationPlan(sql);
	if (plan.transactional) return void (await db.exec(sql));
	for (const statement of plan.statements) await db.exec(statement);
}

/** Every migration in supabase/migrations, in order; `from` and `before` (timestamps) stop around one to test it on existing rows. */
export async function applyAllMigrations(
	db: PGlite,
	{ from = "", before = "~" }: { from?: string; before?: string } = {},
) {
	for (const file of readdirSync(DIRECTORY)
		.filter((entry) => /^\d{14}_.+\.sql$/.test(entry))
		.filter((entry) => entry >= from && entry < before)
		.sort())
		await applyMigrationSql(db, readFileSync(join(DIRECTORY, file), "utf8"));
}
