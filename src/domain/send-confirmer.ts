/**
 * Confirms a send over HTTP, whatever the sockets do. After a message is shown
 * as sent, the page checks that a server view holds its client id: a first
 * check after 2 s, then reading the chat again 1, 2, 4, 8 and at most 15 s
 * apart until one does. The hub and the open chat's stream are not needed (a
 * dead socket, a "Reconnecting…" page, a stale held view): the read is an
 * ordinary request. Meanwhile the message stays shown, as "Sending…".
 */
export const SEND_CHECK_FIRST_MS = 2_000;
const SEND_READ_CAP_MS = 15_000;

/** Wait before check number `attempt` (0 is the first, 2 s after the send). */
export function sendReadDelayMs(attempt: number): number {
	if (attempt <= 0) return SEND_CHECK_FIRST_MS;
	return Math.min(SEND_READ_CAP_MS, 1_000 * 2 ** (attempt - 1));
}

type Timer = ReturnType<typeof setTimeout>;

export function createSendConfirmer(deps: {
	/** Reads the open chat over HTTP and reconciles the view (a refetch). */
	readonly reread: () => void;
	/** Whether the send is still unconfirmed (no view has held its id). */
	readonly unconfirmed: (messageId: string) => boolean;
	/** Called at each check of a still-unconfirmed send (shows "Sending…"). */
	readonly onUnconfirmed?: (messageId: string) => void;
	readonly now?: () => number;
}) {
	const timers = new Map<string, Timer>();
	const stop = (messageId: string) => {
		const timer = timers.get(messageId);
		if (timer !== undefined) clearTimeout(timer);
		timers.delete(messageId);
	};
	const schedule = (messageId: string, attempt: number) => {
		timers.set(
			messageId,
			setTimeout(() => {
				timers.delete(messageId);
				if (!deps.unconfirmed(messageId)) return;
				deps.onUnconfirmed?.(messageId);
				deps.reread();
				schedule(messageId, attempt + 1);
			}, sendReadDelayMs(attempt)),
		);
	};
	return {
		/** Starts watching a send that was just shown. */
		watch(messageId: string) {
			stop(messageId);
			schedule(messageId, 0);
		},
		/** Reads now for every unconfirmed send (the hub's status or a wake changed). */
		readNow() {
			for (const messageId of timers.keys()) {
				if (deps.unconfirmed(messageId)) {
					deps.reread();
					return;
				}
			}
		},
		stopAll() {
			for (const messageId of [...timers.keys()]) stop(messageId);
		},
	};
}
