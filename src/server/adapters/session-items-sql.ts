/**
 * The one way SQL reads a chat's whole transcript from agent_session.
 *
 * `row` is the agent_session row's alias in the statement (`s`, `child`, or
 * `agent_session` itself). `agent_session.items` is only the chat's base: the
 * items up to the last time a writer rewrote the whole array. A send, a turn's
 * progress, its checkpoints and its finalize write item rows
 * (agent_session_item) after it, so the chat is
 * `agent_session_effective_items(row)`
 * (supabase/migrations/20261130090000_*): the base, then the rows past it. Every
 * reader of the whole array goes through here, so none can miss the rows, and
 * every writer of the whole array builds it from here (the mirror trigger then
 * makes the rows equal to it).
 */
export function sessionItemsSql(row = "agent_session") {
	return `agent_session_effective_items(${row})`;
}

/** `sessionItemsSql` as a select-list or returning column named `items`. */
export function sessionItemsColumn(row = "agent_session") {
	return `${sessionItemsSql(row)} as items`;
}
