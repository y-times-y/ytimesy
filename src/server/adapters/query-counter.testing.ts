import type { Pool } from "pg";
import { openDatabaseScopeOnPool } from "./database-scope";
import { withRequestMemo } from "./request-memo";

/**
 * A fake pool that counts the round trips a code path makes. `answer` gets
 * each statement's text and values and returns its rows (default: none).
 * Use it as the database of a scope (countRoundTrips) so database() returns it.
 */
export function countingPool(
	answer: (
		sql: string,
		values: unknown[],
	) => Record<string, unknown>[] = () => [],
) {
	const statements: string[] = [];
	const run = async (statement: unknown, values: unknown[] = []) => {
		const sql =
			typeof statement === "string"
				? statement
				: String((statement as { text?: string }).text ?? "");
		statements.push(sql);
		const rows = answer(sql, values);
		return { rows, rowCount: rows.length };
	};
	const client = { query: run, release: () => undefined };
	const pool = {
		query: run,
		connect: async () => client,
	} as unknown as Pool;
	return {
		pool,
		statements,
		/** How many statements matched (a regular expression or a substring). */
		count: (match: RegExp | string) =>
			statements.filter((sql) =>
				typeof match === "string" ? sql.includes(match) : match.test(sql),
			).length,
	};
}

/**
 * Runs `work` in one web request's worth of scope (a database over the
 * counting pool, the request memo on): what server functions of one page
 * render see. `memo: false` runs it without the memo, as a job would.
 */
export async function countRoundTrips<T>(
	counter: ReturnType<typeof countingPool>,
	work: () => Promise<T>,
	options: { readonly memo?: boolean } = {},
): Promise<T> {
	const opened = openDatabaseScopeOnPool(counter.pool);
	try {
		return await opened.run(() =>
			options.memo === false ? work() : withRequestMemo(work),
		);
	} finally {
		await opened.close();
	}
}
