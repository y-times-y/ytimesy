import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";

/**
 * Test helper: gives a PGlite database whose test built its own small
 * `agent_session` (and `api_turn`) tables the transcript SQL the adapters now
 * call (item rows, the effective-items function, the row writers, the
 * model-history rows). It applies the real migrations, each only when the
 * database does not have it yet, after adding the few columns they read.
 */
const strip = (name: string) =>
	readFileSync(`supabase/migrations/${name}`, "utf8")
		.replace(/^revoke .*$/gm, "")
		.replace(/^alter table .* enable row level security;$/gm, "")
		.replace(/^lock table .*$/gm, "");

const exists = async (db: PGlite, sql: string) =>
	(await db.query<{ ok: boolean }>(sql)).rows[0]?.ok === true;

export async function ensureTranscriptSchema(db: PGlite) {
	await db.exec(
		"alter table agent_session add column if not exists items jsonb not null default '[]', add column if not exists turn_status text, add column if not exists agent_budget jsonb, add column if not exists agent_fork jsonb, add column if not exists waiting_on text, add column if not exists updated_at timestamptz default now()",
	);
	if (
		!(await exists(
			db,
			"select to_regclass('agent_session_item') is not null as ok",
		))
	)
		await db.exec(strip("20261026100000_agent_session_item.sql"));
	if (
		!(await exists(
			db,
			"select exists(select 1 from information_schema.columns where table_name='agent_session' and column_name='items_rev') as ok",
		))
	)
		await db.exec(strip("20261105100000_agent_session_items_rev.sql"));
	await db.exec(
		"alter table agent_session_item add column if not exists rev bigint not null default 0",
	);
	if (
		!(await exists(
			db,
			"select exists(select 1 from information_schema.columns where table_name='agent_session' and column_name='items_base') as ok",
		))
	)
		await db.exec(strip("20261130090000_transcript_rows_source.sql"));
	// A test that built its own tables may have the revision column without its trigger.
	await db.exec(
		`drop trigger if exists agent_session_items_rev_bump on agent_session;
		 create trigger agent_session_items_rev_bump before update of items on agent_session
		 for each row execute function public.agent_session_items_rev_bump();`,
	);
	if (!(await exists(db, "select to_regclass('api_turn') is not null as ok")))
		return;
	if (
		await exists(db, "select to_regclass('api_turn_message') is not null as ok")
	)
		return;
	if (
		await exists(
			db,
			"select exists(select 1 from information_schema.columns where table_name='api_turn' and column_name='id' and data_type='uuid') and exists(select 1 from information_schema.columns where table_name='api_turn' and column_name='messages') as ok",
		)
	) {
		await db.exec(strip("20261130100000_api_turn_message_rows.sql"));
		return;
	}
	// A test whose api_turn is too small for the rows (no uuid id, or no
	// messages): the history is whatever its messages column holds.
	const hasMessages = await exists(
		db,
		"select exists(select 1 from information_schema.columns where table_name='api_turn' and column_name='messages') as ok",
	);
	await db.exec(
		`create or replace function api_turn_effective_messages(t api_turn) returns jsonb language sql stable as $$ select ${hasMessages ? "t.messages" : "'[]'::jsonb"} $$;
		 create or replace function api_turn_message_count(t api_turn) returns integer language sql stable as $$ select ${hasMessages ? "coalesce(jsonb_array_length(t.messages),0)" : "0"} $$;`,
	);
}
