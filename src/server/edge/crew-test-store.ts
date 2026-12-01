import type { PGlite } from "@electric-sql/pglite";
import { crewHubDb } from "../adapters/crew-hub-test-db";
import { bindCrewSql, YSquaredCrewStore } from "./y-squared-crew-pg";

/** One PGlite with the real migration per test file; each test takes its own project. */
let shared: Promise<PGlite> | undefined;
let projects = 0;

const TABLES: Record<string, string> = {
	crew: "ysq_crew",
	wake_events: "ysq_wake_event",
	waiting_hint: "ysq_waiting_hint",
	y2_sent: "ysq_y2_sent",
	schedules: "ysq_schedule",
};

/** A fresh project's crew store on the migrated test database (tests only). */
export async function crewTestDb() {
	shared ??= crewHubDb();
	const db = await shared;
	const projectId = `test-project-${++projects}`;
	const query = async (text: string, values?: unknown[]) => {
		const result = await db.query(text, values);
		return { rows: result.rows as Record<string, unknown>[] };
	};
	const store = new YSquaredCrewStore(bindCrewSql(query, projectId));
	await store.ensure();
	return {
		db,
		projectId,
		query,
		store,
		/** Rows this project has in a table (old SQLite names accepted). */
		async count(table: string) {
			const name = TABLES[table] ?? table;
			const rows = await query(
				`select count(*)::int as n from ${name} where project_id=$1`,
				[projectId],
			);
			return Number(rows.rows[0]?.n);
		},
	};
}
