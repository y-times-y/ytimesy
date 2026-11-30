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
 * The stream window grows with smoothed write duration, up to 30 seconds.
 * This can reduce progress writes when the database slows; it does not bound
 * total load across turns, and immediate lifecycle writes bypass the window.
 * On turn boxes the measured write can be an enqueue rather than the actual
 * database write, so its duration does not reflect database latency.
 */
const DUTY_FACTOR = 20;
const DUTY_MAX_WINDOW_MS = 30_000;

export function dutyWindowMs(writeMs: number) {
	return Math.min(DUTY_MAX_WINDOW_MS, Math.round(writeMs * DUTY_FACTOR));
}

/**
 * The database's global write pressure (domain/write-pressure.ts) multiplies
 * the window; the product is capped so a stream never goes silent for more
 * than a minute, and anything that is not a factor of at least 1 is ignored.
 */
const PRESSURE_MAX_WINDOW_MS = 60_000;

function usablePressure(pressure: (() => number) | undefined) {
	const factor = pressure?.() ?? 1;
	return Number.isFinite(factor) && factor >= 1 ? factor : 1;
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
	options: {
		/** How many times longer than usual a stream write waits (the database's write pressure; 1: not at all). */
		readonly pressure?: () => number;
	} = {},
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
	let streamedAt = 0;
	let streamTimer: ReturnType<typeof setTimeout> | undefined;
	let pendingStream:
		| { items: readonly SessionItem[]; windowMs: number }
		| undefined;
	const cancelStream = () => {
		if (streamTimer) clearTimeout(streamTimer);
		streamTimer = undefined;
		pendingStream = undefined;
	};
	const window = (chat?: readonly SessionItem[]) =>
		Math.min(
			PRESSURE_MAX_WINDOW_MS,
			Math.max(
				progressWindowMs(lastBytes),
				chat ? chatWindowMs(estimatedChatBytes(chat)) : 0,
				dutyWindowMs(writeMs),
			) * usablePressure(options.pressure),
		);
	const scheduleStream = () => {
		if (streamTimer) clearTimeout(streamTimer);
		streamTimer = undefined;
		if (!pendingStream || running || failed) return;
		const wait =
			streamedAt + Math.max(pendingStream.windowMs, window()) - Date.now();
		if (wait > 0) {
			streamTimer = setTimeout(scheduleStream, wait);
			return;
		}
		const { items } = pendingStream;
		pendingStream = undefined;
		streamedAt = Date.now();
		offer(items);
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
				cancelStream();
				onFailure(error);
			})
			.finally(() => {
				running = undefined;
				start();
				scheduleStream();
			});
	};
	const offer = (items: readonly SessionItem[]) => {
		if (failed) throw failure;
		cancelLater();
		cancelStream();
		latest = items;
		start();
	};
	return {
		offer,
		/**
		 * A progress offer that is not urgent (an event of a running step): at
		 * once for an ordinary chat, throttled like a stream delta for a chat
		 * whose every write costs megabytes (the Super agent chat's Claude run
		 * offered one per event, about every 10 s, 12.8 MB each).
		 */
		paced(items: readonly SessionItem[]) {
			const window = this.window(items);
			if (window <= PROGRESS_WINDOW_MS) offer(items);
			else this.stream(items, window);
		},
		/** The window a stream delta waits for, sized to what a write costs now. */
		window,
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
		 * last stream write, else when the window ends. If a write is still in
		 * flight, recheck its measured cost before sending the newest delta.
		 */
		stream(items: readonly SessionItem[], windowMs: number) {
			if (failed) throw failure;
			pendingStream = { items, windowMs };
			scheduleStream();
		},
		/**
		 * Drops a snapshot not yet being written: the caller is about to write
		 * newer items itself (a checkpoint), so writing it first is wasted.
		 */
		supersede() {
			cancelLater();
			cancelStream();
			latest = undefined;
		},
		/** Every caller writes the newest items itself next, or already saved them. */
		async drain() {
			cancelLater();
			cancelStream();
			while (running) await running;
			if (failed) throw failure;
		},
	};
}
