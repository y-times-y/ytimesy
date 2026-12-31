import {
	type ComputerThreadEnd,
	computerThreadEndOf,
} from "../../../../../src/domain/computer-thread-end.ts";
import type { SessionItem } from "../../../../../src/domain/session-item.ts";
import type { ChatStore } from "./store.ts";

/** Enough to hold the card a turn ended on; its request is looked for further back only for a Super agent. */
const END_ITEMS = 12;
const REQUEST_ITEMS = 400;

/**
 * How a thread of this computer alone ended, for the person's phone. Null for
 * a thread the server holds (it tells the phone itself), a subagent or a side
 * chat, and for an end that is no news.
 */
export function threadEndOf(
	store: ChatStore,
	chatId: string,
	settled: "completed" | "failed" | "cancelled",
): ComputerThreadEnd | null {
	const info = store.chatInfo(chatId);
	const meta = info?.meta;
	if (!info || !meta?.localOnly || meta.movedToCloud || meta.sideOf)
		return null;
	if (store.getHelper(chatId)) return null;
	const superAgent = store.localY2Project(chatId) !== null;
	const count = superAgent ? REQUEST_ITEMS : END_ITEMS;
	return computerThreadEndOf({
		items: store
			.itemsRange(chatId, Math.max(0, info.itemCount - count), info.itemCount)
			.map((row) => row.item as SessionItem),
		settled,
		superAgent,
		goesOn: store.queueList(chatId).length > 0,
	});
}
