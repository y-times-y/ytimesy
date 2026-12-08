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
	return {
		add(session: OwnTurn) {
			byChat.set(session.turn.session_id, session);
		},
		/** Only the turn that is registered now: an older one ending must not forget a newer one. */
		remove(session: OwnTurn) {
			if (byChat.get(session.turn.session_id) === session)
				byChat.delete(session.turn.session_id);
		},
		/** True when the chat had a turn here and it was told to stop. */
		stop(chatId: string) {
			const session = byChat.get(chatId);
			if (!session) return false;
			session.cancelNow();
			abortLive(session.turn.id);
			return true;
		},
	};
}
