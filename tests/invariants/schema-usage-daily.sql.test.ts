import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, expect, it } from "vitest";

/**
 * DB-07 (docs/invariants/usage-and-schema.md): deleting a project never fails
 * because of usage bookkeeping. Runs the real migration
 * supabase/migrations/20261125140000_usage_daily.sql on PGlite, over the
 * smallest stand-ins for the tables it references.
 */
let db: PGlite;
const migration = readFileSync(
	join(
		import.meta.dirname,
		"../../supabase/migrations/20261125140000_usage_daily.sql",
	),
	"utf8",
);

beforeEach(async () => {
	db = new PGlite();
	await db.exec(`
	 create role anon; create role authenticated;
	 create table auth_user(id text primary key);
	 create table project(id uuid primary key, user_id text references auth_user(id));
	 create table test_session_event(action text constraint test_session_event_action_check check (action in ('minted')));
	 insert into auth_user values('alice');
	 insert into project values('11111111-1111-1111-1111-111111111111','alice'),('22222222-2222-2222-2222-222222222222','alice');`);
	await db.exec(migration);
});
afterEach(async () => {
	await db.close();
});

/** One day's usage row, as recordTurnUsage writes it (src/server/adapters/usage-rollup.ts). */
const usageRow = (projectId: string) =>
	db.query(
		`insert into usage_daily(user_id,day,provider,model_id,project_id,source,turns)
		 values('alice','2026-11-27','openai','gpt-5',$1,'box',1)`,
		[projectId],
	);

it("control: deleting one project keeps its usage, unassigned", async () => {
	await usageRow("11111111-1111-1111-1111-111111111111");
	await db.query(
		"delete from project where id='11111111-1111-1111-1111-111111111111'",
	);
	expect((await db.query("select project_id from usage_daily")).rows).toEqual([
		{ project_id: null },
	]);
});

it("DB-07 counterexample: deleting a second project used the same day with the same model fails on usage_daily_key", async () => {
	await usageRow("11111111-1111-1111-1111-111111111111");
	await usageRow("22222222-2222-2222-2222-222222222222");
	await db.query(
		"delete from project where id='11111111-1111-1111-1111-111111111111'",
	);
	await expect(
		db.query(
			"delete from project where id='22222222-2222-2222-2222-222222222222'",
		),
	).rejects.toThrow(/usage_daily_key/);
});
