import { startsTurn } from "./child-task-activity";
import type { LocalNextSuggestion } from "./next-suggestion";
import type { SessionItem, SessionTurnStatus } from "./session-item";

/**
 * A turn running on this computer hands its items to the app's own window as
 * the runner makes them, so the first words show without waiting for the
 * round trip through the server (write, push, read). The server's copy stays
 * the record: its next snapshot replaces what is shown here.
 */
export type LocalTurnProgress = {
	readonly sessionId: string;
	readonly turnId: string;
	readonly items: readonly SessionItem[];
	readonly settled?: "completed" | "failed" | "cancelled";
	/** A send that did not start (or a waiting message dropped): the line to show; no items. */
	readonly refused?: {
		readonly code: string;
		readonly message: string;
		/** The waiting message it is about: the page takes it off the chat. */
		readonly messageId?: string;
	};
	/** Sent after the turn settled, with no items: its next message suggestion. */
	readonly suggestion?: LocalNextSuggestion;
	/**
	 * The local store's revision of the chat once these items were committed
	 * there (the commit comes before the event). Absent when no store holds it.
	 */
	readonly rev?: number;
};

function refusalOf(value: unknown): LocalTurnProgress["refused"] | null {
	if (!value || typeof value !== "object") return null;
	const { code, message, messageId } = value as Record<string, unknown>;
	if (typeof code !== "string" || typeof message !== "string" || !message)
		return null;
	return {
		code,
		message,
		...(typeof messageId === "string" && messageId ? { messageId } : {}),
	};
}

function suggestionOf(value: unknown): LocalNextSuggestion | null {
	if (!value || typeof value !== "object") return null;
	const { chatId, messageId, text } = value as Record<string, unknown>;
	return typeof chatId === "string" &&
		typeof messageId === "string" &&
		typeof text === "string" &&
		text
		? { chatId, messageId, text }
		: null;
}

/** What came over the bridge, or null when it is not a local turn's items. */
export function parseLocalTurnProgress(
	value: unknown,
): LocalTurnProgress | null {
	if (!value || typeof value !== "object") return null;
	const event = value as Record<string, unknown>;
	if (typeof event.sessionId !== "string" || typeof event.turnId !== "string")
		return null;
	const refused = refusalOf(event.refused);
	if (!Array.isArray(event.items)) return null;
	const suggestion = suggestionOf(event.suggestion);
	if (event.items.length === 0 && !refused && !suggestion) return null;
	for (const item of event.items)
		if (
			!item ||
			typeof item !== "object" ||
			typeof (item as { id?: unknown }).id !== "string" ||
			typeof (item as { kind?: unknown }).kind !== "string"
		)
			return null;
	return {
		sessionId: event.sessionId,
		turnId: event.turnId,
		items: event.items as SessionItem[],
		...(typeof event.rev === "number" &&
		Number.isInteger(event.rev) &&
		event.rev >= 0
			? { rev: event.rev }
			: {}),
		...(refused ? { refused } : {}),
		...(suggestion ? { suggestion } : {}),
		...(event.settled === "completed" ||
		event.settled === "failed" ||
		event.settled === "cancelled"
			? { settled: event.settled }
			: {}),
	};
}

/**
 * The chat's items with the turn's own items from its first item on replaced
 * by the runner's newer copy; null when nothing changes: the first item is
 * not in the view (another turn, a chat not loaded), or the view is already as
 * far along or further (a server snapshot that got here first is not rolled
 * back).
 */
export function mergeLocalTurnItems(
	current: readonly SessionItem[],
	turnItems: readonly SessionItem[],
): readonly SessionItem[] | null {
	const first = turnItems[0];
	if (!first) return null;
	const at = current.findIndex((item) => item.id === first.id);
	if (at < 0) return null;
	const ownIds = new Set(turnItems.map((item) => item.id));
	const isWaiting = (item: SessionItem) =>
		item.kind === "userMessage" && item.queued === true;
	// A turn started after this one (the person's next message, a wake) is not
	// this turn's: its last copy is applied again when the view changes, and
	// must not take a message just sent off the screen.
	const newer = current.findIndex(
		(item, index) =>
			index > at &&
			startsTurn(item) &&
			!isWaiting(item) &&
			!ownIds.has(item.id),
	);
	const end = newer < 0 ? current.length : newer;
	const later = current.slice(end).filter((item) => !ownIds.has(item.id));
	const shown = current.slice(at, end);
	// A message sent mid-turn waits in the view's tail (the runner's copy never
	// holds it until it starts): it stays shown, after the turn's items.
	const waiting = shown.filter(
		(item) => isWaiting(item) && !ownIds.has(item.id),
	);
	// The waiting copies are not the turn's own: they do not count toward its size.
	const tail = shown.filter((item) => !isWaiting(item));
	if (JSON.stringify(turnItems).length <= JSON.stringify(tail).length)
		return null;
	return [...current.slice(0, at), ...turnItems, ...waiting, ...later];
}

/**
 * The open chat once its turn on this computer has settled (the runner's last
 * event carries `settled`): out of running at once, with the turn's settled
 * items, instead of waiting for the next read. Until then a message sent next
 * was shown as waiting behind a turn that had already ended, and a Stop of
 * that message's turn left the chat Working for good (the stop guard takes a
 * waiting message for a turn still to come). Null when nothing changes: the
 * view is not running, the event has not settled, or its turn is not the open
 * chat's last (a newer turn runs, or the turn is not shown).
 */
export function viewSettledByLocalTurn(
	view: {
		readonly turnStatus: SessionTurnStatus;
		readonly items: readonly SessionItem[];
	},
	event: LocalTurnProgress,
): { turnStatus: SessionTurnStatus; items: SessionItem[] } | null {
	const first = event.items[0];
	if (view.turnStatus !== "running" || !event.settled || !first) return null;
	const at = view.items.findIndex((item) => item.id === first.id);
	if (at < 0) return null;
	const own = new Set(event.items.map((item) => item.id));
	const after = view.items.slice(at + 1).filter((item) => !own.has(item.id));
	const waiting = (item: SessionItem) =>
		item.kind === "userMessage" && item.queued === true;
	// A turn started after this one (not a message still waiting): not this turn's end.
	if (after.some((item) => startsTurn(item) && !waiting(item))) return null;
	return {
		turnStatus: event.settled === "failed" ? "failed" : "completed",
		items: [
			...view.items.slice(0, at),
			...event.items,
			...after.filter(waiting),
		],
	};
}
