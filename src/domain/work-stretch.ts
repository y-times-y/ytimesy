import { commandsEnded } from "./chat-event";
import type { SessionItem } from "./session-item";

/**
 * How long a thread has been working, across its wake-ups. The rule is written
 * down once, in supabase/migrations/20261231200000_work_started_at.sql, where
 * a trigger keeps the start for every thread the server runs. A computer's own
 * store holds its threads' helpers, queue and commands, which the server never
 * sees, so it applies the same rule here when a turn starts.
 */
export function continuesStretch(input: {
	/** How the thread's last turn ended (the store's word). */
	readonly lastTurn: string | null;
	/** What starts the new turn. */
	readonly opening: SessionItem | undefined;
	/** One of the thread's helpers runs. */
	readonly helperRuns: boolean;
	/** A message waited in the thread's queue (this turn's own, or another). */
	readonly queued: boolean;
}): boolean {
	// Send now stops the turn to send what waited.
	if (input.lastTurn !== "completed" && input.lastTurn !== "cancelled")
		return false;
	if (input.queued) return true;
	if (input.lastTurn === "cancelled") return false;
	if (input.helperRuns) return true;
	const item = input.opening;
	if (item?.kind !== "userMessage") return false;
	return item.sentBy === "helper" || commandsEnded(item.text) !== null;
}
