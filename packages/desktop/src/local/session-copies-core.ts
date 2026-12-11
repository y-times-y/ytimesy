/**
 * The rules of a session that is more than one chat here, as pure functions.
 * A session's own chat (its id comes from the session's key) is the only one
 * the sync adds, removes and remembers. A second chat is made only when the
 * person asks ("Import as new chat"): the own chat was continued here and the
 * original went on in its tool, so neither can be written over the other.
 * Nothing here touches a file, the store or the network.
 */

/** The store's view of one chat made from a session. */
export type CopyInfo = {
	readonly state: "pending" | "missing" | "ready";
	/** When the original was last active, as of the last copy. */
	readonly originalUpdatedAt: number;
	/** Nothing was said to this chat here: it is still only the original's. */
	readonly untouched: boolean;
};
export type SessionCopy = CopyInfo & { readonly chatId: string };

/**
 * The chat that holds the most of the original: the session's own chat, or the
 * newest second chat once that one is as new or newer.
 */
export function newestCopy(
	primary: SessionCopy | undefined,
	copy: SessionCopy | undefined,
): SessionCopy | undefined {
	if (!copy) return primary;
	if (!primary) return copy;
	return copy.originalUpdatedAt >= primary.originalUpdatedAt ? copy : primary;
}

/**
 * The session's newest chat was continued here and the original has grown
 * since that copy: two histories, neither of which may replace the other.
 */
export function isDiverged(
	session: { readonly updatedAt: number },
	newest: CopyInfo | undefined,
): boolean {
	return Boolean(
		newest &&
			newest.state === "ready" &&
			!newest.untouched &&
			session.updatedAt > newest.originalUpdatedAt,
	);
}

/** The listed sessions, each diverged one marked `newer`; the others are the same objects. */
export function markNewer<
	Row extends { readonly id: string; readonly updatedAt: number },
>(input: {
	readonly sessions: readonly Row[];
	readonly chatIdOf: (sessionKey: string) => string;
	/** The sessions' own chats, by chat id. */
	readonly info: ReadonlyMap<string, CopyInfo>;
	/** The newest second chat of each session, by session key. */
	readonly copies: ReadonlyMap<string, SessionCopy>;
}): (Row & { readonly newer?: true })[] {
	return input.sessions.map((session) => {
		const chatId = input.chatIdOf(session.id);
		const own = input.info.get(chatId);
		const newest = newestCopy(
			own ? { ...own, chatId } : undefined,
			input.copies.get(session.id),
		);
		return isDiverged(session, newest)
			? { ...session, newer: true as const }
			: session;
	});
}

export type AdoptPlan =
	/** Today's way: the session's own chat is made (or filled) and opened; one that is ready is opened as it is. */
	| { readonly do: "import" }
	/** A chat that is already here is opened as it is. */
	| { readonly do: "open"; readonly chatId: string }
	/** The newest chat is untouched: it is read again in place, then opened. */
	| { readonly do: "refresh"; readonly chatId: string }
	/** A second chat of its own. */
	| { readonly do: "copy" };

/**
 * What choosing a session does. An ordinary choice opens the newest chat that
 * is here. "Import as new chat" makes a second chat only when the newest one
 * was continued here and the original is newer than it: an untouched one is
 * read again in place, and a row that was stale opens what is here.
 */
export function planAdopt(input: {
	readonly asNew: boolean;
	/** When the original was last active, as read just now. */
	readonly originalUpdatedAt: number;
	readonly primary?: SessionCopy;
	readonly copy?: SessionCopy;
}): AdoptPlan {
	const newest = newestCopy(input.primary, input.copy);
	if (!newest) return { do: "import" };
	const own = newest === input.primary;
	if (!input.asNew)
		return own ? { do: "import" } : { do: "open", chatId: newest.chatId };
	if (newest.state !== "ready") return { do: "import" };
	if (input.originalUpdatedAt <= newest.originalUpdatedAt)
		return { do: "open", chatId: newest.chatId };
	return newest.untouched
		? { do: "refresh", chatId: newest.chatId }
		: { do: "copy" };
}
