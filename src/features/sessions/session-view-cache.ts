/**
 * How many chats' full views (every transcript item) the page keeps for a
 * quick switch back. The page used to keep every chat it had ever read, for
 * hours: with many chats that is hundreds of megabytes and a renderer the
 * browser kills ("Aw, Snap", error code 5).
 */
export const MAX_REMEMBERED_VIEWS = 12;

/**
 * Stores `view` as the newest entry and drops the least recently used beyond
 * the limit. Chats in `keep` (the open one, running ones) are never dropped.
 */
export function rememberView<View>(
	views: Map<string, View>,
	chatId: string,
	view: View,
	keep: ReadonlySet<string>,
	max = MAX_REMEMBERED_VIEWS,
) {
	views.delete(chatId);
	views.set(chatId, view);
	for (const id of views.keys()) {
		if (views.size <= max) break;
		if (id !== chatId && !keep.has(id)) views.delete(id);
	}
}
