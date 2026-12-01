// The one connection pool the whole workload shares (at most 12, as
// Hyperdrive's limit), instrumented: how long each call waited for a
// connection and how long each statement ran. The adapters reach it through
// database() because it is installed as the process pool (database.ts).
import pg from "pg";
import type { Recorder } from "./metrics";

/** A short name for a statement: its label comment, else its verb and table. */
export function statementKind(sql: string): string {
	const label = /\/\*\s*([A-Za-z0-9_.-]+)\s*\*\//.exec(sql);
	if (label) return label[1];
	const text = sql.replace(/\s+/g, " ").trim().toLowerCase();
	const write =
		/\b(insert into|delete from)\s+([a-z_."]+)/.exec(text) ??
		/(?<!for )\bupdate\s+(?!set\b)([a-z_."]+)/.exec(text);
	if (write)
		return write.length === 3
			? `${write[1].split(" ")[0]} ${write[2]}`
			: `update ${write[1]}`;
	const read = /\bfrom\s+([a-z_."]+)/.exec(text);
	if (read) return `select ${read[1]}`;
	const verb =
		/^(begin|commit|rollback|savepoint|release|set|select|with)/.exec(text);
	return verb ? verb[1] : "other";
}

const instrumented = Symbol("loadtest.instrumented");
type Instrumentable = pg.PoolClient & { [instrumented]?: true };

export type MeteredPool = {
	readonly pool: pg.Pool;
	/** Per statement kind: "stmt:<kind>" durations; "wait" is the connection waits. */
	readonly statements: Recorder;
};

export function createMeteredPool(options: {
	readonly url: string;
	readonly max: number;
	readonly statements: Recorder;
}): MeteredPool {
	// The production pool's timeouts (database.ts).
	const pool = new pg.Pool({
		connectionString: options.url,
		max: options.max,
		application_name: "ytimesy-loadtest",
		connectionTimeoutMillis: 10_000,
		idleTimeoutMillis: 30_000,
		statement_timeout: 20_000,
		idle_in_transaction_session_timeout: 30_000,
	});
	pool.on("error", () => {});
	const recorder = options.statements;
	const connect = pool.connect.bind(pool) as () => Promise<Instrumentable>;
	const instrument = (client: Instrumentable) => {
		if (client[instrumented]) return client;
		client[instrumented] = true;
		const query = client.query.bind(client) as (...args: unknown[]) => unknown;
		(client as unknown as { query: unknown }).query = (...args: unknown[]) => {
			const first = args[0] as string | { text?: string } | undefined;
			const sql = typeof first === "string" ? first : (first?.text ?? "");
			const kind = `stmt:${statementKind(sql)}`;
			const startedAt = performance.now();
			const result = query(...args) as Promise<unknown> | undefined;
			if (!result || typeof result.then !== "function") return result;
			return result.then(
				(value) => {
					recorder.record(kind, performance.now() - startedAt);
					return value;
				},
				(error) => {
					recorder.error(kind);
					throw error;
				},
			);
		};
		return client;
	};
	(pool as unknown as { connect: unknown }).connect = async () => {
		const startedAt = performance.now();
		const client = await connect();
		recorder.record("wait", performance.now() - startedAt);
		return instrument(client);
	};
	(pool as unknown as { query: unknown }).query = async (
		...args: unknown[]
	) => {
		const client = (await pool.connect()) as Instrumentable;
		try {
			return await (client.query as (...a: unknown[]) => Promise<unknown>)(
				...args,
			);
		} finally {
			client.release();
		}
	};
	return { pool, statements: recorder };
}

/** Installs the pool as the process pool the adapters' database() returns. */
export function installAsProcessDatabase(pool: pg.Pool) {
	(
		globalThis as typeof globalThis & { ytimesyDatabasePool?: pg.Pool }
	).ytimesyDatabasePool = pool;
}
