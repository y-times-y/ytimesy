import { desktopBridge } from "#/domain/desktop-bridge";
import type { BodyHit } from "#/domain/sidebar-search";

/**
 * Loaded when the sidebar's search field first opens, so the ranking and the
 * body reads stay out of the first-load bundle.
 */
export {
	buildSearchDocs,
	fold,
	highlightParts,
	matchesWords,
	queryWords,
	rankSidebarSearch,
	searchStatusLine,
} from "#/domain/sidebar-search";

/** Shortest query sent to the text index: one letter matches every chat. */
export const BODY_QUERY_MIN = 2;

export type BodyAnswer = {
	readonly hits: ReadonlyMap<string, BodyHit>;
	readonly indexing: boolean;
};

const NONE: BodyAnswer = { hits: new Map(), indexing: false };

/**
 * Message-text hits for the chats this computer holds, from the desktop app
 * (src: the local store's text index). The query goes to the app only; in a
 * browser, or an older app, there are none. Never throws.
 */
export async function fetchBodyHits(query: string): Promise<BodyAnswer> {
	const search = desktopBridge()?.chats?.search;
	if (!search || query.trim().length < BODY_QUERY_MIN) return NONE;
	try {
		const answer = await search({ query });
		if (!answer || !Array.isArray(answer.hits)) return NONE;
		return {
			indexing: answer.indexing === true,
			hits: new Map(
				answer.hits.map((hit) => [
					hit.chatId,
					{ snippet: hit.snippet, position: hit.position },
				]),
			),
		};
	} catch {
		return NONE;
	}
}
