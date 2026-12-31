import type { ComputerThreadEnd } from "../../domain/computer-thread-end";

/** An end older than this is no news when the connection comes back. */
export const THREAD_END_KEPT_MS = 10 * 60_000;
const TURNS_REMEMBERED = 200;

/**
 * Tells the server that a thread only this computer knows ended, once per
 * turn. While the connection is down the newest end of each thread waits for it.
 */
export function createThreadEnds(
	/** False when the connection is down. */
	send: (chatId: string, end: ComputerThreadEnd) => boolean,
	now: () => number = Date.now,
) {
	const told = new Set<string>();
	const waiting = new Map<string, { end: ComputerThreadEnd; at: number }>();
	return {
		ended(
			turnId: string,
			chatId: string,
			read: () => ComputerThreadEnd | null,
		) {
			if (told.has(turnId)) return;
			told.add(turnId);
			if (told.size > TURNS_REMEMBERED)
				for (const oldest of told) {
					told.delete(oldest);
					break;
				}
			// What waited is about an older turn of this thread.
			waiting.delete(chatId);
			try {
				const end = read();
				if (end && !send(chatId, end)) waiting.set(chatId, { end, at: now() });
			} catch {
				// A turn never fails over its notification.
			}
		},
		/** The connection is back. */
		up() {
			for (const [chatId, { end, at }] of [...waiting])
				if (now() - at > THREAD_END_KEPT_MS || send(chatId, end))
					waiting.delete(chatId);
		},
	};
}
