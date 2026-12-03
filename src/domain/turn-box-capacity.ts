/**
 * How many turns one runner box runs at once. A load test with 100 users
 * (2026-12-03) showed 2 boxes at 6 each (12 turns) queueing everyone else while
 * the boxes sat at 5% CPU and 285 MB of 2 GiB: a turn waits on the model and the
 * workspace, and costs about 12 MB. 24 on a t3.small is about 0.3 GiB of turns
 * on a 216 MB base.
 */
export const DEFAULT_TURN_BOX_CAPACITY = 24;
export const MAX_TURN_BOX_CAPACITY = 32;

export function turnBoxCapacity(value: string | undefined): number {
	const capacity = Number(value ?? DEFAULT_TURN_BOX_CAPACITY);
	if (
		!Number.isInteger(capacity) ||
		capacity < 1 ||
		capacity > MAX_TURN_BOX_CAPACITY
	)
		throw new Error(
			`Turn box capacity must be between 1 and ${MAX_TURN_BOX_CAPACITY}.`,
		);
	return capacity;
}
