/**
 * The computer's "this chat changed" notice to the hub (device-hub-protocol.ts
 * `changed`): a chat id and a counter, never content. A page that has the chat
 * open reads it live when told, so a reply shows within a second or two instead
 * of waiting for a poll.
 *
 * At most one notice per chat per `gapMs`: the first change goes at once, the
 * ones that follow inside the gap become one trailing notice at its end (the
 * last change is never left unsaid). Nothing runs while nothing changes.
 */
export function createChangeNotice(options: {
	/** Sends one notice; false when the hub socket is down (the page's poll covers it). */
	readonly send: (chatId: string, n: number) => boolean;
	readonly gapMs?: number;
	readonly now?: () => number;
}) {
	const gapMs = options.gapMs ?? 1_500;
	const now = options.now ?? Date.now;
	const chats = new Map<
		string,
		{
			lastSentAt: number;
			timer: ReturnType<typeof setTimeout> | undefined;
			n: number;
		}
	>();
	let stopped = false;

	function fire(chatId: string) {
		const entry = chats.get(chatId);
		if (!entry) return;
		entry.timer = undefined;
		entry.lastSentAt = now();
		try {
			options.send(chatId, entry.n);
		} catch {
			// A notice is a hint: the page's poll covers a send that failed.
		}
	}

	return {
		/** A chat's items or state changed. */
		changed(chatId: string) {
			if (stopped) return;
			let entry = chats.get(chatId);
			if (!entry) {
				// Remember few chats: an idle one is forgotten.
				if (chats.size >= 64) {
					const oldest = chats.keys().next().value;
					if (oldest !== undefined) {
						clearTimeout(chats.get(oldest)?.timer);
						chats.delete(oldest);
					}
				}
				entry = {
					lastSentAt: Number.NEGATIVE_INFINITY,
					timer: undefined,
					n: 0,
				};
				chats.set(chatId, entry);
			}
			entry.n++;
			if (entry.timer) return;
			const wait = entry.lastSentAt + gapMs - now();
			if (wait <= 0) return fire(chatId);
			entry.timer = setTimeout(() => fire(chatId), wait);
			entry.timer.unref?.();
		},
		stop() {
			stopped = true;
			for (const entry of chats.values()) clearTimeout(entry.timer);
			chats.clear();
		},
	};
}
