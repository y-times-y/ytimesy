import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

/** A PGlite database with the real crew and hub migration applied (tests only). */
export async function crewHubDb() {
	const db = new PGlite();
	await db.exec("create role anon; create role authenticated;");
	await db.exec(
		readFileSync(
			"supabase/migrations/20261130050000_crew_and_user_hub_tables.sql",
			"utf8",
		),
	);
	return db;
}

/**
 * The `database()` the adapters see, over one PGlite session. A client holds
 * the session from `connect()` to `release()` (its transaction), and pool
 * queries wait for it, as a second connection would wait on a held lock: two
 * writers of one key never interleave.
 */
export function pgliteDatabase(db: PGlite) {
	let busy: Promise<void> = Promise.resolve();
	const run = async (text: string, values?: unknown[]) => {
		const result = await db.query(text, values);
		return {
			...result,
			rowCount: result.affectedRows ?? result.rows.length,
		};
	};
	return {
		query: async (text: string, values?: unknown[]) => {
			await busy;
			return run(text, values);
		},
		async connect() {
			const turn = busy;
			let done!: () => void;
			busy = new Promise<void>((resolve) => {
				done = resolve;
			});
			await turn;
			return {
				query: run,
				release: () => done(),
			};
		},
	};
}
