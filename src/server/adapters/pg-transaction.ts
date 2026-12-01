import { database } from "./database";

/** One statement on a connection: `$1`-style placeholders, rows back. */
export type PgQuery = (
	text: string,
	values?: unknown[],
) => Promise<{ rows: Record<string, unknown>[] }>;

/**
 * Runs `run` in one transaction on one connection, holding a per-key advisory
 * lock until it commits. Two callers with the same key never overlap, in this
 * isolate or another: this is the single writer the Durable Objects were.
 * The lock is released by the commit or the rollback.
 */
export async function withKeyedTransaction<T>(
	key: string,
	run: (query: PgQuery) => Promise<T>,
): Promise<T> {
	const client = await database().connect();
	const query: PgQuery = (text, values) =>
		client.query(text, values) as Promise<{ rows: Record<string, unknown>[] }>;
	try {
		await client.query("begin");
		await client.query(
			"select pg_advisory_xact_lock(hashtextextended($1, 0))",
			[key],
		);
		const result = await run(query);
		await client.query("commit");
		return result;
	} catch (error) {
		try {
			await client.query("rollback");
		} catch {
			// The connection is gone; the server rolls the transaction back.
		}
		throw error;
	} finally {
		client.release();
	}
}

/** A read on the pool (no lock, no transaction). */
export const poolQuery: PgQuery = (text, values) =>
	database().query(text, values) as Promise<{
		rows: Record<string, unknown>[];
	}>;
