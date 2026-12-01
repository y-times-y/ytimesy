/**
 * Read-only load report for the production database: WAL rate over a window,
 * active statements, hot table sizes and connections, with a verdict against
 * the Supabase compute baselines. See docs/usage-and-load-reports.md.
 *
 *   PROD_DATABASE_URL=... node --import tsx scripts/db-load-report.ts [--seconds 30]
 *
 * Never writes: the session is read-only and every statement is a select.
 * Prints counts, sizes and statements with literals removed; no row data.
 */
import pg from "pg";
import { assertProductionSource } from "./db-backup-format";
import {
	connectionVerdict,
	formatBytes,
	formatTable,
	groupActive,
	mbps,
	walBytesPerSecond,
	walVerdict,
} from "./db-load-report-lib";
import { supabaseCertificate } from "./supabase-certificate";

const HOT_TABLES = [
	"agent_session",
	"agent_session_item",
	"api_turn",
	"claude_code_turn_request",
	"claude_code_session",
	"infrastructure_usage_window",
	"infrastructure_usage_total",
	"project_trace",
	"background_job",
];

const url = process.env.PROD_DATABASE_URL;
if (!url) throw new Error("Set PROD_DATABASE_URL.");
assertProductionSource(url);
const argSeconds = process.argv.indexOf("--seconds");
const seconds = Number(
	argSeconds >= 0 ? (process.argv[argSeconds + 1] ?? "30") : "30",
);
if (!(seconds > 0)) throw new Error("--seconds must be positive.");

const client = new pg.Client({
	connectionString: url
		.replace(/[?&]sslrootcert=[^&]*/, "")
		.replace(/[?&]sslmode=[^&]*/, ""),
	ssl: { ca: supabaseCertificate(process.env), rejectUnauthorized: true },
	application_name: "ytimesy-db-load-report",
});
await client.connect();
await client.query("set default_transaction_read_only = on");
const rows = async (sql: string, values: unknown[] = []) =>
	(await client.query(sql, values)).rows;
const lsn = async () =>
	String((await rows("select pg_current_wal_lsn()::text as lsn"))[0]?.lsn);
const activeSnapshot = () =>
	rows(
		`select query, extract(epoch from (now() - query_start))::float as seconds
		 from pg_stat_activity
		 where state = 'active' and pid <> pg_backend_pid() and datname = current_database()`,
	);

try {
	const startLsn = await lsn();
	const snapshots = [await activeSnapshot()];
	await new Promise((resolve) => setTimeout(resolve, (seconds * 1000) / 2));
	snapshots.push(await activeSnapshot());
	await new Promise((resolve) => setTimeout(resolve, (seconds * 1000) / 2));
	snapshots.push(await activeSnapshot());
	const endLsn = await lsn();

	const bytesPerSecond = walBytesPerSecond(startLsn, endLsn, seconds);
	console.log(
		`WAL over ${seconds} s: ${formatBytes(bytesPerSecond)}/s (${mbps(bytesPerSecond).toFixed(2)} MB/s)`,
	);
	const wal = walVerdict(mbps(bytesPerSecond));
	console.log(wal.lines.join("\n"));

	console.log("\nActive statements (3 snapshots, literals removed):");
	snapshots.forEach((snapshot, i) => {
		console.log(` snapshot ${i + 1}: ${snapshot.length} active`);
		console.log(
			formatTable(
				groupActive(snapshot)
					.slice(0, 5)
					.map((g) => ({
						statement: g.statement,
						count: g.count,
						longest_s: g.longestSeconds.toFixed(1),
					})),
			),
		);
	});

	console.log("\nHot table sizes:");
	console.log(
		formatTable(
			(
				await rows(
					`select c.relname as name, pg_total_relation_size(c.oid)::float as total,
					 pg_relation_size(c.oid)::float as heap, c.reltuples::float as est_rows
					 from pg_class c join pg_namespace n on n.oid = c.relnamespace
					 where n.nspname = 'public' and c.relkind = 'r' and c.relname = any($1)
					 order by total desc`,
					[HOT_TABLES],
				)
			).map((r) => ({
				table: r.name,
				total: formatBytes(r.total),
				heap: formatBytes(r.heap),
				est_rows: Math.max(0, Math.round(r.est_rows)),
			})),
		),
	);

	const byState = await rows(
		`select coalesce(state, 'background') as state, count(*)::int as count
		 from pg_stat_activity where datname = current_database() group by 1 order by 2 desc`,
	);
	const [{ max }] = await rows(
		"select current_setting('max_connections')::int as max",
	);
	const total = byState.reduce((a, r) => a + r.count, 0);
	console.log("\nConnections by state:");
	console.log(formatTable(byState));
	const connections = connectionVerdict(total, max);
	console.log(connections.lines.join("\n"));

	console.log(`\nVerdict: WAL ${wal.level}, connections ${connections.level}.`);
	if (wal.level === "stop" || connections.level === "stop")
		process.exitCode = 2;
} finally {
	await client.end();
}
