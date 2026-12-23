/**
 * The turns this computer's own window started, by chat. Stop from the window
 * reaches them here: the runner holds the turn, so the app stops it itself, for
 * a turn the server also knows (registered) as for one only this computer
 * holds. Without this a registered local chat's Stop went to the server, which
 * either refused it (the chat sits under another project) or answered with an
 * empty draft that blanked the open chat and put the cloud model back.
 */
type OwnTurn = {
	readonly turn: { readonly id: string; readonly session_id: string };
	cancelNow(): void;
};

export function createLocalTurnRegistry(abortLive: (turnId: string) => void) {
	const byChat = new Map<string, OwnTurn>();
	/** Chats whose send is starting (registering): there is no turn to stop yet. */
	const starting = new Set<string>();
	/** A Stop asked while a chat's send was starting: the turn stops as soon as it exists. */
	const stopAsked = new Set<string>();
	/** Who waits for a turn to be over. */
	const over = new Map<OwnTurn, (() => void)[]>();
	return {
		/** Resolves once the turn the chat runs now is over (at once with none). */
		ended(chatId: string) {
			const session = byChat.get(chatId);
			if (!session) return Promise.resolve();
			return new Promise<void>((resolve) => {
				over.set(session, [...(over.get(session) ?? []), resolve]);
			});
		},
		/** A send for this chat has begun and its turn does not exist yet. */
		starting(chatId: string) {
			starting.add(chatId);
		},
		/** The send is over (its turn exists, or it never became one): an unused Stop is forgotten. */
		startFinished(chatId: string) {
			starting.delete(chatId);
			stopAsked.delete(chatId);
		},
		add(session: OwnTurn) {
			const chatId = session.turn.session_id;
			byChat.set(chatId, session);
			if (stopAsked.delete(chatId)) {
				session.cancelNow();
				abortLive(session.turn.id);
			}
		},
		/** Only the turn that is registered now: an older one ending must not forget a newer one. */
		remove(session: OwnTurn) {
			if (byChat.get(session.turn.session_id) === session)
				byChat.delete(session.turn.session_id);
			for (const done of over.get(session) ?? []) done();
			over.delete(session);
		},
		/** True when the chat had a turn here and it was told to stop. */
		stop(chatId: string) {
			const session = byChat.get(chatId);
			if (!session) {
				if (!starting.has(chatId)) return false;
				stopAsked.add(chatId);
				return true;
			}
			session.cancelNow();
			abortLive(session.turn.id);
			return true;
		},
	};
}
