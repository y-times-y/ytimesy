import type { SessionItem } from "#/domain/session-item";

/**
 * A streaming step writes its progress at most once per window; the last
 * deltas of a window still go out when it ends (offerLater), and step end,
 * turn end, stop and failure write at once. Keep the window within the reveal
 * layer’s catch-up time: a longer window drains its text buffer before the
 * next snapshot and makes continuous output stop/start.
 */
export const PROGRESS_WINDOW_MS = 250;

/**
 * Every snapshot carries the whole chat (a long chat is 0.5-1 MB, written
 * to two rows and read back by the relay), so a short window on a big chat
 * costs the database more than it gains. The window grows with the payload
 * to keep writes near this many bytes per ms, up to the cap; the client's
 * reveal spreads each burst over the cadence it sees (smooth-reveal.ts).
 */
const PROGRESS_BYTES_PER_MS = 400;
const PROGRESS_MAX_WINDOW_MS = 1_500;

export function progressWindowMs(snapshotBytes: number) {
	return Math.min(
		PROGRESS_MAX_WINDOW_MS,
		Math.max(
			PROGRESS_WINDOW_MS,
			Math.round(snapshotBytes / PROGRESS_BYTES_PER_MS),
		),
	);
}

/**
 * What a progress write costs the database is the whole chat, not the
 * snapshot: the SQL rebuilds `agent_session.items` (and the log, the TOAST
 * table and the mirror rows) from the chat's earlier items on every write.
 * On 2026-11-29 those statements were 98% of the database's WAL (289 of
 * 295 GB since 2026-10-27, about 1 MB of WAL per write, 1.5-7.8 MB on the
 * 6,000-item Super agent chat) and exhausted its Disk IO budget. The window
 * therefore also grows with the chat's stored size: one write per
 * CHAT_BYTES_PER_MS of chat, so small and ordinary chats (under 1 MB) keep
 * the 250 ms cadence, and the biggest one is written about every 5 s.
 */
const CHAT_BYTES_PER_MS = 4_000;
const CHAT_MAX_WINDOW_MS = 5_000;

export function chatWindowMs(chatBytes: number) {
	return Math.min(
		CHAT_MAX_WINDOW_MS,
		Math.max(PROGRESS_WINDOW_MS, Math.round(chatBytes / CHAT_BYTES_PER_MS)),
	);
}

/**
 * What a write cost the database a moment ago bounds the next one: one
 * write per DUTY_FACTOR times its own duration, so a turn spends at most
 * about 1/DUTY_FACTOR of a database connection on progress however big its
 * chat is or however slow the database is right now. A slow database (the
 * 2026-11-29 overload: 280-540 ms writes, CPU at 95%) therefore gets fewer
 * writes, not more; with many turns at once the total stays bounded by the
 * number of turns over DUTY_FACTOR. Fast writes keep the cadences above.
 */
const DUTY_FACTOR = 20;
const DUTY_MAX_WINDOW_MS = 30_000;

export function dutyWindowMs(writeMs: number) {
	return Math.min(DUTY_MAX_WINDOW_MS, Math.round(writeMs * DUTY_FACTOR));
}

/** Items are replaced, never mutated, so each is serialized once. */
const itemBytes = new WeakMap<object, number>();

export function estimatedChatBytes(items: readonly SessionItem[]) {
	let total = 0;
	for (const item of items) {
		let bytes = itemBytes.get(item);
		if (bytes === undefined) {
			bytes = JSON.stringify(item).length;
			itemBytes.set(item, bytes);
		}
		total += bytes;
	}
	return total;
}

/** Streams do not wait on storage; checkpoint/finalization must drain this writer first. */
export function turnProgressWriter(
	/** Resolves to the snapshot's size in bytes when it knows it. */
	write: (items: readonly SessionItem[]) => Promise<unknown>,
	onFailure: (error: unknown) => void,
) {
	let latest: readonly SessionItem[] | undefined;
	let running: Promise<void> | undefined;
	let failed = false;
	let failure: unknown;
	/** Size of the last snapshot written. */
	let lastBytes = 0;
	/** How long the last writes took (smoothed), in ms. */
	let writeMs = 0;
	/** Items history is replaced, never mutated, so the same array is already stored. */
	let stored: readonly SessionItem[] | undefined;
	/** A throttled snapshot waiting for its window to end (offerLater). */
	let later: ReturnType<typeof setTimeout> | undefined;
	let laterItems: readonly SessionItem[] | undefined;
	const cancelLater = () => {
		if (later) clearTimeout(later);
		later = undefined;
		laterItems = undefined;
	};
	const start = () => {
		if (running || failed || !latest) return;
		running = (async () => {
			while (latest) {
				const snapshot = latest;
				latest = undefined;
				if (snapshot === stored) continue;
				const startedAt = Date.now();
				const bytes: unknown = await write(snapshot);
				const took = Date.now() - startedAt;
				writeMs = writeMs === 0 ? took : Math.round((writeMs + took) / 2);
				if (typeof bytes === "number") lastBytes = bytes;
				stored = snapshot;
			}
		})()
			.catch((error: unknown) => {
				failed = true;
				failure = error;
				latest = undefined;
				onFailure(error);
			})
			.finally(() => {
				running = undefined;
				start();
			});
	};
	/** When a stream snapshot last went out (now, or when its window ended). */
	let streamedAt = 0;
	const offer = (items: readonly SessionItem[]) => {
		if (failed) throw failure;
		cancelLater();
		latest = items;
		start();
	};
	return {
		offer,
		/** The window a stream delta waits for, sized to what a write costs now. */
		window: (chat?: readonly SessionItem[]) =>
			Math.max(
				progressWindowMs(lastBytes),
				chat ? chatWindowMs(estimatedChatBytes(chat)) : 0,
				dutyWindowMs(writeMs),
			),
		/** A checkpoint stored `items` with the model history, so writing them again is wasted. */
		markStored(items: readonly SessionItem[]) {
			stored = items;
		},
		/**
		 * Offers `items` once `delayMs` has passed, unless an offer, a supersede
		 * or a drain comes first: a stream throttled to one write per window
		 * still shows its last deltas when the window ends, not at its next
		 * event (a tool call can be followed by seconds of silence).
		 */
		offerLater(items: readonly SessionItem[], delayMs: number) {
			if (failed) throw failure;
			laterItems = items;
			later ??= setTimeout(
				() => {
					const items = laterItems;
					later = undefined;
					laterItems = undefined;
					if (items && !failed) {
						streamedAt = Date.now();
						offer(items);
					}
				},
				Math.max(0, delayMs),
			);
		},
		/**
		 * Stream deltas: writes at once when `windowMs` has passed since the
		 * last stream write, else when the window ends, so at most one write
		 * per window and the newest delta is never older than the window.
		 */
		stream(items: readonly SessionItem[], windowMs: number) {
			const wait = streamedAt + windowMs - Date.now();
			if (wait <= 0) {
				streamedAt = Date.now();
				offer(items);
			} else this.offerLater(items, wait);
		},
		/**
		 * Drops a snapshot not yet being written: the caller is about to write
		 * newer items itself (a checkpoint), so writing it first is wasted.
		 */
		supersede() {
			cancelLater();
			latest = undefined;
		},
		/** Every caller writes the newest items itself next, or already saved them. */
		async drain() {
			cancelLater();
			while (running) await running;
			if (failed) throw failure;
		},
	};
}
