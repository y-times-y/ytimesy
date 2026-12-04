import { databaseCa } from "./database-ca";
import { startRuntimeStats } from "../node/runtime-stats";
import { Pool } from "pg";
import { databaseConfig } from "../config";
import {
	accountQueryBytes,
	byteAccountingEnabled,
} from "./database-byte-accounting";
import { scopedDatabase } from "./database-scope";

const processDatabase = globalThis as typeof globalThis & {
	ytimesyDatabasePool?: Pool;
};
export function database() {
	const scoped = scopedDatabase();
	if (scoped) return scoped;
	return processDatabasePool();
}

/** The process-wide pool (DATABASE_URL, DATABASE_POOL_MAX): the Node origin's only pool. */
/** The connection string and TLS options every process connection uses (the pool, the hub listener). */
export function processDatabaseConnectionOptions() {
	const config = databaseConfig();
	const sslCa = databaseCa(process.env.DATABASE_SSL_CA);
	let connectionString = config.DATABASE_URL;
	if (sslCa) {
		// pg's URL parser overrides explicit TLS options if URL certificate fields remain.
		const url = new URL(connectionString);
		for (const key of ["sslmode", "sslrootcert", "sslcert", "sslkey"])
			url.searchParams.delete(key);
		connectionString = url.href;
	}
	return {
		connectionString,
		...(sslCa ? { ssl: { ca: sslCa, rejectUnauthorized: true } } : {}),
	};
}

export function processDatabasePool() {
	if (!processDatabase.ytimesyDatabasePool) {
		const config = databaseConfig();
		const pool = new Pool({
			...processDatabaseConnectionOptions(),
			max: config.DATABASE_POOL_MAX,
			application_name: "ytimesy",
			connectionTimeoutMillis: 10000,
			idleTimeoutMillis: 30000,
			maxLifetimeSeconds: 300,
			statement_timeout: 20000,
			idle_in_transaction_session_timeout: 30000,
		});
		pool.on("error", () => {
			console.warn(
				"Idle database connection failed; the pool will replace it.",
			);
		});
		if (byteAccountingEnabled()) accountQueryBytes(pool);
		startRuntimeStats(pool);
		processDatabase.ytimesyDatabasePool = pool;
	}
	return processDatabase.ytimesyDatabasePool;
}

export async function closeDatabase() {
	const pool = processDatabase.ytimesyDatabasePool;
	if (!pool) return;
	await pool.end();
	if (processDatabase.ytimesyDatabasePool === pool)
		delete processDatabase.ytimesyDatabasePool;
}
