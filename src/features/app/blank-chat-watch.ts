/**
 * The blank-chat check (docs/diagnostics.md): a chat is selected, and for
 * longer than `afterMs` neither its transcript nor its composer is on the
 * page, or the view shown is not that chat's. Each chat is told once per page
 * load. Pure: the caller looks at the page and the clock.
 */
export const BLANK_CHAT_AFTER_MS = 3_000;

export type BlankChatLook = {
	/** The selected chat, if any. */
	readonly chatId: string | undefined;
	/** The view the page holds is the selected chat's (or the chat is still opening). */
	readonly viewIsChats: boolean;
	readonly timelineMounted: boolean;
	readonly composerMounted: boolean;
};

export function chatLooksBlank(look: BlankChatLook) {
	if (!look.chatId) return false;
	return !look.viewIsChats || (!look.timelineMounted && !look.composerMounted);
}

export function createBlankChatWatch(afterMs = BLANK_CHAT_AFTER_MS) {
	let chatId: string | undefined;
	let blankSince: number | null = null;
	const told = new Set<string>();
	return {
		/** One look at the page; the chat's id the first time it has been blank long enough, else null. */
		look(look: BlankChatLook, now: number): string | null {
			if (look.chatId !== chatId) {
				chatId = look.chatId;
				blankSince = null;
			}
			if (!chatLooksBlank(look)) {
				blankSince = null;
				return null;
			}
			blankSince ??= now;
			if (now - blankSince < afterMs || !chatId || told.has(chatId))
				return null;
			told.add(chatId);
			return chatId;
		},
	};
}

/** What the page shows now, for one look (the chat view's own markers). */
export function chatViewMounted(root: ParentNode = document) {
	return {
		// The transcript, or the empty chat's own state in its place.
		timelineMounted: Boolean(
			root.querySelector(".session-timeline, .session-empty-state"),
		),
		composerMounted: Boolean(root.querySelector(".session-composer")),
	};
}
