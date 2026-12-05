import { databaseCa } from "./database-ca";
import { startRuntimeStats } from "../node/runtime-stats";
import { Pool } from "pg";
import { databaseConfig } from "../config";
import {
	accountQueryBytes,
	byteAccountingEnabled,
} from "./database-byte-accounting";
import { nulSafeDatabase } from "./database-nul-guard";
import { scopedDatabase } from "./database-scope";
import {
	guardedStatement,
	invalidateRequestMemo,
	requestMemoActive,
} from "./request-memo";

const processDatabase = globalThis as typeof globalThis & {
	ytimesyDatabasePool?: Pool;
};
export function database() {
	// Every statement's parameters are made NUL-safe (jsonb rejects \u0000).
	const pool = nulSafeDatabase(scopedDatabase() ?? processDatabasePool());
	return requestMemoActive() ? guardedDatabase(pool) : pool;
}

const guards = new WeakMap<Pool, Pool>();
type Call = (...args: unknown[]) => unknown;

/**
 * The pool, for a request that memoizes reads (request-memo.ts): a statement
 * that may write empties the memo before it runs, and a checked-out client (a
 * transaction) empties it when taken and again when released, so a memoized
 * read never outlives a write made through this pool in the same request.
 */
function guardedDatabase(pool: Pool): Pool {
	let guarded = guards.get(pool);
	if (!guarded) {
		guarded = new Proxy(pool, {
			get(target, property) {
				const value = Reflect.get(target, property, target);
				if (typeof value !== "function") return value;
				if (property === "query")
					return (...args: unknown[]) =>
						guardedStatement(args[0], () =>
							(value as Call).apply(target, args),
						);
				if (property === "connect")
					return (...args: unknown[]) => {
						invalidateRequestMemo();
						const taken = (value as Call).apply(target, args);
						return taken instanceof Promise ? taken.then(guardedClient) : taken;
					};
				return (value as Call).bind(target);
			},
		});
		guards.set(pool, guarded);
	}
	return guarded;
}

function guardedClient<T extends object>(client: T): T {
	return new Proxy(client, {
		get(target, property) {
			const value = Reflect.get(target, property, target);
			if (typeof value !== "function") return value;
			if (property === "release")
				return (...args: unknown[]) => {
					invalidateRequestMemo();
					return (value as Call).apply(target, args);
				};
			if (property === "query")
				return (...args: unknown[]) =>
					guardedStatement(args[0], () => (value as Call).apply(target, args));
			return (value as Call).bind(target);
		},
	});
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
