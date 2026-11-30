/**
 * Read-only: where the database's write volume (WAL) comes from, and which
 * chats are big enough to be expensive to rewrite. Run it when Supabase warns
 * about Disk IO, or on a schedule:
 *
 *   node --env-file=.env --import tsx scripts/db-wal-report.ts
 *
 * Target: DB_REPORT_DATABASE_URL, else DATABASE_URL (a read-only role is fine).
 * Prints counts and sizes only: no query parameters and no chat content.
 * Why it exists: on 2026-11-29 the progress statements rewriting whole chats
 * were 98% of 309 GB of WAL on a database under 1 GB (docs/database-write-budget.md).
 */
import pg from "pg";
import { supabaseCertificate } from "./supabase-certificate";

const url = process.env.DB_REPORT_DATABASE_URL ?? process.env.DATABASE_URL;
if (!url) throw new Error("Set DB_REPORT_DATABASE_URL or DATABASE_URL.");
const client = new pg.Client({
	connectionString: url
		.replace(/[?&]sslrootcert=[^&]*/, "")
		.replace(/[?&]sslmode=[^&]*/, ""),
	ssl: {
		ca: supabaseCertificate(
			process.env,
			process.env.SUPABASE_CA_PATH ?? ".secrets/supabase-ca.crt",
		),
		rejectUnauthorized: true,
	},
});
await client.connect();
await client.query("set default_transaction_read_only = on");
const rows = async (sql: string) => (await client.query(sql)).rows;
try {
	const [since] = await rows(
		"select stats_reset::text s, (select pg_size_pretty(sum(wal_bytes)) from pg_stat_statements) t from pg_stat_statements_info",
	);
	console.log(`WAL recorded since ${since.s}: ${since.t}`);
	console.log("\nTop statements by WAL (calls, WAL, WAL per call, share):");
	console.table(
		await rows(`select left(regexp_replace(query,'\\s+',' ','g'),90) statement, calls, pg_size_pretty(wal_bytes) wal,
		 pg_size_pretty((wal_bytes/greatest(calls,1))::bigint) per_call,
		 round(100.0*wal_bytes/nullif(sum(wal_bytes) over (),0),1) pct
		 from pg_stat_statements where wal_bytes>0 order by wal_bytes desc limit 10`),
	);
	console.log(
		"\nBiggest chats (stored items; every progress write rewrites the whole value):",
	);
	console.table(
		await rows(`select chat_role, left(id::text,8) chat, pg_size_pretty(pg_column_size(items)::bigint) items,
		 jsonb_array_length(items) n_items from agent_session order by pg_column_size(items) desc limit 8`),
	);
	const [share] =
		await rows(`select count(*) filter (where pg_column_size(items) > 1000000) over_1mb,
	 count(*) filter (where pg_column_size(items) > 5000000) over_5mb, count(*) chats from agent_session`);
	console.log(
		`Chats over 1 MB: ${share.over_1mb}, over 5 MB: ${share.over_5mb}, of ${share.chats}.`,
	);
	const [wal] = await rows("select wal_bytes::text w from pg_stat_wal");
	console.log(
		`\nWAL counter now: ${(Number(wal.w) / 1073741824).toFixed(1)} GiB (the write budget reads this: YTIMESY_WAL_BUDGET_MB_PER_MIN, default 12).`,
	);
} finally {
	await client.end();
}
