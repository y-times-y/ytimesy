import { databaseCa } from "./database-ca";
import { AsyncLocalStorage } from "node:async_hooks";
import { Pool } from "pg";
import { stepTimingEnabled, timed, timedCall } from "../services/step-timing";
import { boundedWait } from "./bounded";
import {
	accountQueryBytes,
	byteAccountingEnabled,
	flushEgressSummaryIfDue,
} from "./database-byte-accounting";
import {
	logConnectionFailure,
	poolStats,
	retryConnectFailure,
} from "./dropped-connection-retry";
import { withInvocationTasks } from "./invocation-tasks";

type DatabaseScope = {
	pool: Pool;
	resources: Map<symbol, Promise<unknown>>;
	cleanup: (() => Promise<void>)[];
};
const scope = new AsyncLocalStorage<DatabaseScope>();

export function scopedDatabase() {
	return scope.getStore()?.pool;
}

/**
 * A read cached across the invocations (Worker requests or durable steps)
 * of an isolate. On Workers, awaiting another request's pending I/O can hang
 * this one for good (that request may end, cancelling it): a pending read is
 * shared only within the invocation that started it, a settled one with any.
 */
export type InvocationSharedRead = {
	readonly owner: object | undefined;
	settled: boolean;
};

export function invocationSharedRead(
	promise: Promise<unknown>,
): InvocationSharedRead {
	const read: InvocationSharedRead = {
		owner: scope.getStore(),
		settled: false,
	};
	const settle = () => {
		read.settled = true;
	};
	promise.then(settle, settle);
	return read;
}

export function usableInThisInvocation(read: InvocationSharedRead) {
	return read.settled || read.owner === scope.getStore();
}

/** Typed resource keys are private to their owner; request-owned clients close before their database. */
export function scopedResource<T>(
	key: symbol,
	create: () => Promise<T>,
	dispose: (value: T) => Promise<void>,
): Promise<T> | undefined {
	const current = scope.getStore();
	if (!current) return undefined;
	const existing = current.resources.get(key);
	if (existing) return existing as Promise<T>;
	const ready = create()
		.then((value) => {
			current.cleanup.push(() => dispose(value));
			return value;
		})
		.catch((cause) => {
			current.resources.delete(key);
			throw cause;
		});
	current.resources.set(key, ready);
	return ready;
}

/** The longest one teardown step of a database scope is waited for. */
const SCOPE_TEARDOWN_MS = 10_000;

/** Connections belong to one invocation; no Worker socket escapes into another request. */
export async function withDatabaseScope<T>(
	connectionString: string,
	run: () => Promise<T>,
	sslCa: string | null | undefined = process.env.DATABASE_SSL_CA,
	/** Lists each query in the running step trace (a traced request). */
	options: { readonly timeQueries?: boolean } = {},
) {
	const opened = openDatabaseScope(connectionString, sslCa, options);
	try {
		return await opened.run(run);
	} finally {
		await opened.close();
	}
}

/**
 * A database scope that outlives one call: `run` enters it again and again
 * (each run waits for the tasks it started), `close` tears it down once. A
 * box's Worker socket holds one for its whole life, so its dozens of reads
 * and writes a minute share a connection instead of each opening a pool and
 * a new connection (protocol start, authentication: the CPU the Worker is
 * billed for). The pool closes idle connections itself and reconnects.
 */
export function openDatabaseScope(
	connectionString: string,
	sslCa: string | null | undefined = process.env.DATABASE_SSL_CA,
	options: {
		readonly timeQueries?: boolean;
		readonly max?: number;
		readonly idleTimeoutMillis?: number;
	} = {},
) {
	sslCa = databaseCa(sslCa);
	const url = new URL(connectionString);
	if (sslCa) {
		// pg's URL parser overrides explicit TLS options if URL certificate fields remain.
		for (const key of ["sslmode", "sslrootcert", "sslcert", "sslkey"])
			url.searchParams.delete(key);
	}
	const pool = new Pool({
		connectionString: sslCa ? url.href : connectionString,
		...(sslCa ? { ssl: { ca: sslCa, rejectUnauthorized: true } } : {}),
		max: options.max ?? 2,
		...(options.idleTimeoutMillis !== undefined
			? { idleTimeoutMillis: options.idleTimeoutMillis }
			: {}),
		connectionTimeoutMillis: 10000,
		statement_timeout: 20000,
		idle_in_transaction_session_timeout: 30000,
	});
	// An idle or checked-out client's connection died (the pool replaces it).
	pool.on("error", (error) =>
		logConnectionFailure("client-error", error, 0, poolStats(pool)),
	);
	retryPoolConnects(pool);
	if (options.timeQueries || stepTimingEnabled()) timePool(pool);
	if (byteAccountingEnabled()) accountQueryBytes(pool);
	return scopeOnPool(pool, true);
}

/**
 * A scope over a pool the caller owns (the Node origin's one process pool):
 * the same per-scope resources, task tracking and teardown as
 * openDatabaseScope, but `close` never ends the pool, so a box socket on the
 * origin keeps its own scope (its resources close with it) while every
 * socket's queries share the process pool's connection cap.
 */
export function openDatabaseScopeOnPool(pool: Pool) {
	return scopeOnPool(pool, false);
}

function scopeOnPool(pool: Pool, ownsPool: boolean) {
	const current: DatabaseScope = { pool, resources: new Map(), cleanup: [] };
	return {
		run: <T>(run: () => Promise<T>) =>
			scope.run(current, () => withInvocationTasks(run)),
		async close() {
			// Each teardown is bounded: the invocation (a chat object's alarm) is
			// billed until it returns, and a hung disposer or pool end held a
			// finished turn's alarm open for 6-14 minutes.
			for (const close of current.cleanup.splice(0).reverse())
				await boundedWait(
					scope
						.run(current, close)
						.catch(() => console.warn("Request resource cleanup failed.")),
					SCOPE_TEARDOWN_MS,
					() => console.warn("Request resource cleanup timed out."),
				);
			if (ownsPool)
				await boundedWait(pool.end(), SCOPE_TEARDOWN_MS, () =>
					console.warn("Database pool did not close in time."),
				);
			// An isolate (or chat object) can be evicted right after this: write
			// the egress window now if it is a minute old, not only at 10 minutes.
			if (byteAccountingEnabled()) flushEgressSummaryIfDue();
		},
	};
}

/**
 * A connect that timed out or was refused never ran a statement, so the
 * promise forms of connect() and query() repeat it (250 ms, then 750 ms)
 * before the caller sees a failure. Each failure logs its cause and the
 * pool's counts. Callback forms are left alone.
 */
function retryPoolConnects(pool: Pool) {
	if (typeof pool.query !== "function" || typeof pool.connect !== "function")
		return;
	const query = pool.query.bind(pool) as (...args: unknown[]) => unknown;
	const connect = pool.connect.bind(pool) as (...args: unknown[]) => unknown;
	Object.assign(pool, {
		query: (...args: unknown[]) =>
			typeof args.at(-1) === "function"
				? query(...args)
				: retryConnectFailure(() => query(...args) as Promise<unknown>, {
						stage: "query",
						stats: () => poolStats(pool),
					}),
		connect: (...args: unknown[]) =>
			args.length
				? connect(...args)
				: retryConnectFailure(() => connect() as Promise<unknown>, {
						stage: "connect",
						stats: () => poolStats(pool),
					}),
	});
}

/** Development diagnostics: attributes pooled queries and client checkouts to the current step. */
function timePool(pool: Pool) {
	const query = pool.query.bind(pool) as (...args: unknown[]) => unknown;
	const connect = pool.connect.bind(pool) as (...args: unknown[]) => unknown;
	Object.assign(pool, {
		query: (...args: unknown[]) =>
			typeof args.at(-1) === "function"
				? query(...args)
				: timedCall(
						"db:query",
						`sql ${typeof args[0] === "string" ? args[0] : "?"}`,
						() => query(...args) as Promise<unknown>,
					),
		connect: (...args: unknown[]) =>
			args.length
				? connect(...args)
				: timed("db:connect", () => connect() as Promise<unknown>).then(
						(client) => timeClient(client as { query: unknown }),
					),
	});
}

const timedClient = Symbol("timedClient");
/** Checked-out clients (transactions) are listed like pooled queries. */
function timeClient(client: { query: unknown; [timedClient]?: true }) {
	if (client[timedClient]) return client;
	const query = (client.query as (...args: unknown[]) => unknown).bind(client);
	Object.assign(client, {
		[timedClient]: true,
		query: (...args: unknown[]) =>
			typeof args.at(-1) === "function"
				? query(...args)
				: timedCall(
						"db:query",
						`tx ${typeof args[0] === "string" ? args[0] : "?"}`,
						() => query(...args) as Promise<unknown>,
					),
	});
	return client;
}
