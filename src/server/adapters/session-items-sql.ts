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

/**
 * For a statement that builds the whole array from `sessionItemsSql(row)` and
 * can meet a send: true only while the chat is the one the statement read.
 * An update that waited for the chat's row sees that row's new columns, but
 * the function still reads agent_session_item as the statement first saw it,
 * so a message a send had just added (a row only) was missing from the new
 * array and the mirror trigger deleted it (production, 2026-12-28: the turn
 * it started could never load). The inner read keeps the statement's first
 * revision, so the update then matches nothing and its caller tries again.
 */
export function sessionUnchangedSql(row = "agent_session") {
	return `${row}.items_rev=(select seen.items_rev from agent_session seen where seen.id=${row}.id)`;
}

/** Tries of a write that a send (sessionUnchangedSql) can turn away. */
export const SESSION_REWRITE_ATTEMPTS = 5;

/**
 * Adding one item to a chat inside a larger statement, without rewriting the
 * chat: `locked` (this select list, `for update`) takes the row and its next
 * revision, agent_session_write_turn_rows adds the item after what is saved
 * by then (it reads the rows afresh, unlike sessionItemsSql), and this `set`
 * stamps the chat. `written` may be missing for a chat that gets no item.
 */
export const LOCKED_FOR_APPEND =
	"s.items_rev+1 as rev,coalesce(s.items_len,jsonb_array_length(s.items)) as len";
export const APPENDED_SET =
	"items_rev=case when written.base is null then s.items_rev else locked.rev end,items_len=case when written.base is null then s.items_len else locked.len end,items_base=case when written.base<coalesce(s.items_base,locked.len) then written.base else s.items_base end";
