import { queryTag } from "./database-byte-accounting";

/** A round trip longer than this is logged (db.wait). */
export const DATABASE_WAIT_LOG_MS = 100;
/** At most this many lines a minute per isolate; the rest are counted. */
const LINES_PER_MINUTE = 20;

type Waitable = {
	totalCount: number;
	idleCount: number;
	waitingCount: number;
	query: (...args: unknown[]) => unknown;
	connect: (...args: unknown[]) => unknown;
};

let windowStart = Number.NEGATIVE_INFINITY;
let written = 0;

/**
 * Logs (`db.wait`) every query or client checkout of this pool that took
 * longer than DATABASE_WAIT_LOG_MS in the Worker. Through Hyperdrive a
 * query's time includes waiting for one of its origin connections: on
 * 2026-11-29 a statement that ran in 0.03 ms in Postgres took 4.5 s here,
 * waiting behind turn writes for one of 5. The statement's shape (label,
 * hash, first words), never its values. Promise-style calls only.
 */
export function watchDatabaseWaits<T extends Waitable>(
	pool: T,
	name: string,
	log: (line: string) => void = (line) => console.warn(line),
	now: () => number = Date.now,
): T {
	const report = (kind: "query" | "connect", sql: string, ms: number) => {
		if (ms <= DATABASE_WAIT_LOG_MS) return;
		const at = now();
		if (!(Math.abs(at - windowStart) < 60_000)) {
			windowStart = at;
			written = 0;
		}
		if (written >= LINES_PER_MINUTE) return;
		written++;
		log(
			`db.wait ${JSON.stringify({
				kind,
				pool: name,
				ms: Math.round(ms),
				...(sql ? { query: queryTag(sql) } : {}),
				total: pool.totalCount,
				idle: pool.idleCount,
				waiting: pool.waitingCount,
				...(written === LINES_PER_MINUTE
					? { suppressed: "further lines this minute" }
					: {}),
			})}`,
		);
	};
	const timeQuery =
		(query: (...args: unknown[]) => unknown) =>
		(...args: unknown[]) => {
			if (typeof args.at(-1) === "function") return query(...args);
			const first = args[0] as string | { text?: unknown } | undefined;
			const sql =
				typeof first === "string"
					? first
					: typeof first?.text === "string"
						? first.text
						: "";
			const started = performance.now();
			const running = query(...args) as Promise<unknown>;
			const done = () => report("query", sql, performance.now() - started);
			running.then(done, done);
			return running;
		};
	const query = pool.query.bind(pool);
	const connect = pool.connect.bind(pool);
	Object.assign(pool, {
		query: timeQuery(query),
		connect: (...args: unknown[]) => {
			if (args.length) return connect(...args);
			const started = performance.now();
			return (connect() as Promise<{ query: Waitable["query"] }>).then(
				(client) => {
					report("connect", "", performance.now() - started);
					client.query = timeQuery(client.query.bind(client));
					return client;
				},
			);
		},
	});
	return pool;
}
