import { transcriptTailEnabled } from "./turn-items-storage";

/**
 * The one way SQL reads a chat's whole transcript from agent_session.
 *
 * `row` is the agent_session row's alias in the statement (`s`, `child`, or
 * `agent_session` itself). With the tail off (today) this is the plain
 * `row.items` column; with it on, `agent_session_effective_items(row)` reads
 * the chat as `items` up to the running turn's first item followed by the
 * turn's tail (supabase/migrations/20261129240000_*). Every reader of the
 * whole array goes through here, so none can miss a tail.
 */
export function sessionItemsSql(
	row = "agent_session",
	env: Record<string, string | undefined> = process.env,
) {
	return transcriptTailEnabled(env)
		? `agent_session_effective_items(${row})`
		: `${row}.items`;
}

/** `sessionItemsSql` as a select-list or returning column named `items`. */
export function sessionItemsColumn(
	row = "agent_session",
	env: Record<string, string | undefined> = process.env,
) {
	return transcriptTailEnabled(env)
		? `${sessionItemsSql(row, env)} as items`
		: "items";
}

/**
 * The `set` clauses that fold the tail for a statement that writes the
 * chat's whole `items`: the new array is built from the effective chat
 * (sessionItemsSql) and the tail is cleared in the same statement, so a tail
 * is never left over a newer array. Empty with the tail off. Ends with a
 * comma, for use before another clause.
 */
export function foldTailSetSql(
	env: Record<string, string | undefined> = process.env,
) {
	return transcriptTailEnabled(env)
		? "items_tail=null,items_tail_from=null,"
		: "";
}
