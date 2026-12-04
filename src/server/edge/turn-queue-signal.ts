/**
 * Wakes the box claims waiting in this process when a turn is queued, so a
 * long-polled claim answers at once instead of at its next 2 s look at the
 * queue (about 1 s late on average). The signal is only a hint: a missed one
 * (another process queued the turn, the listener is down) costs the old
 * recheck, never a lost turn.
 */
const waiting = new Set<() => void>();

/** A turn was queued: every waiting claim looks at the queue now. */
export function signalTurnQueued(): void {
	const woken = [...waiting];
	waiting.clear();
	for (const wake of woken) wake();
}

/**
 * Resolves after `ms`, or as soon as a turn is queued, or when `signal`
 * aborts, whichever comes first.
 */
export function waitForTurnQueued(
	ms: number,
	signal?: AbortSignal,
): Promise<void> {
	return new Promise<void>((resolve) => {
		const done = () => {
			clearTimeout(timer);
			waiting.delete(done);
			signal?.removeEventListener("abort", done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		waiting.add(done);
		signal?.addEventListener("abort", done, { once: true });
	});
}

/** For tests: claims currently waiting. */
export const waitingClaims = () => waiting.size;
