import type { SessionItem } from "./session-item";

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
	/**
	 * The local store's revision of the chat once these items were committed
	 * there (the commit comes before the event). Absent when no store holds it.
	 */
	readonly rev?: number;
};

/** What came over the bridge, or null when it is not a local turn's items. */
export function parseLocalTurnProgress(
	value: unknown,
): LocalTurnProgress | null {
	if (!value || typeof value !== "object") return null;
	const event = value as Record<string, unknown>;
	if (typeof event.sessionId !== "string" || typeof event.turnId !== "string")
		return null;
	if (!Array.isArray(event.items) || event.items.length === 0) return null;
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
	const tail = current.slice(at);
	if (JSON.stringify(turnItems).length <= JSON.stringify(tail).length)
		return null;
	return [...current.slice(0, at), ...turnItems];
}
