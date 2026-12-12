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
	/**
	 * The original as of this moment is all in the chat: when the original was
	 * last active as of the last copy, or the moment that copy was read if later.
	 */
	readonly originalUpdatedAt: number;
	/** Nothing was said to this chat here: it is still only the original's. */
	readonly untouched: boolean;
};
export type SessionCopy = CopyInfo & { readonly chatId: string };
/**
 * A second chat as made: one the person put away (archived) is `hidden`. It
 * still counts as what they brought in, and is never opened or read again.
 */
export type MadeCopy = SessionCopy & { readonly hidden?: boolean };
/** The second chats of one session. */
export type SessionCopies = {
	/** The newest ever made, put away or not: the row never asks again for what it holds. */
	readonly made: MadeCopy;
	/** The newest that is still listed, if any: the one an ordinary choice opens. */
	readonly shown?: SessionCopy;
};

/**
 * The chat that holds the most of the original: the session's own chat, or the
 * newest second chat once that one is as new or newer.
 */
export function newestCopy<Copy extends SessionCopy>(
	primary: SessionCopy | undefined,
	copy: Copy | undefined,
): SessionCopy | Copy | undefined {
	if (!copy) return primary;
	if (!primary) return copy;
	return copy.originalUpdatedAt >= primary.originalUpdatedAt ? copy : primary;
}

/**
 * The original has grown past the newest chat ever made of it, and that chat
 * will not follow by itself: it was continued here (two histories, neither of
 * which may replace the other), or the person put it away. An untouched chat
 * that is listed is read again in place instead.
 */
export function isDiverged(
	session: { readonly updatedAt: number },
	newest: (CopyInfo & { readonly hidden?: boolean }) | undefined,
): boolean {
	return Boolean(
		newest &&
			newest.state === "ready" &&
			(!newest.untouched || newest.hidden) &&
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
	/** The second chats of each session that has any, by session key. */
	readonly copies: ReadonlyMap<string, SessionCopies>;
}): (Row & { readonly newer?: true })[] {
	return input.sessions.map((session) => {
		const chatId = input.chatIdOf(session.id);
		const own = input.info.get(chatId);
		const newest = newestCopy(
			own ? { ...own, chatId } : undefined,
			input.copies.get(session.id)?.made,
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
 * is listed. "Import as new chat" makes a second chat only when the original
 * is newer than the newest chat ever made of it and that chat was continued
 * here or put away: an untouched listed one is read again in place, and a row
 * that was stale opens what is here. A chat that was put away is never opened
 * or written.
 */
export function planAdopt(input: {
	readonly asNew: boolean;
	/** When the original was last active, as the list said. */
	readonly originalUpdatedAt: number;
	readonly primary?: SessionCopy;
	readonly copies?: SessionCopies;
}): AdoptPlan {
	const listed = newestCopy(input.primary, input.copies?.shown);
	const openListed: AdoptPlan =
		listed && listed !== input.primary
			? { do: "open", chatId: listed.chatId }
			: { do: "import" };
	if (!input.asNew) return openListed;
	const made = input.copies?.made;
	const newest = newestCopy(input.primary, made);
	if (!newest || newest.state !== "ready") return { do: "import" };
	if (input.originalUpdatedAt <= newest.originalUpdatedAt)
		return listed?.state === "ready"
			? { do: "open", chatId: listed.chatId }
			: openListed;
	if (newest === made && made.hidden) return { do: "copy" };
	return newest.untouched
		? { do: "refresh", chatId: newest.chatId }
		: { do: "copy" };
}
