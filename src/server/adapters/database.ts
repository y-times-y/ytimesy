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
	if (!processDatabase.ytimesyDatabasePool) {
		const config = databaseConfig();
		// A private CA (the Supabase pooler's) is given explicitly, as the request
		// scopes do (database-scope.ts); pg's URL parser would override it.
		const sslCa = process.env.DATABASE_SSL_CA;
		const url = sslCa ? new URL(config.DATABASE_URL) : null;
		if (url)
			for (const key of ["sslmode", "sslrootcert", "sslcert", "sslkey"])
				url.searchParams.delete(key);
		const pool = new Pool({
			connectionString: url ? url.href : config.DATABASE_URL,
			...(sslCa ? { ssl: { ca: sslCa, rejectUnauthorized: true } } : {}),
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
