/**
 * Backoff of the silent reconnects after a live socket drops (about 15 s in
 * all). The first is immediate: after a deploy or a blip the new server is
 * usually already there, so waiting first only kept the panel blank.
 */
export const SILENT_RECONNECT_DELAYS_MS = [0, 500, 1_000, 2_000, 4_000, 8_000];

/**
 * When a desktop or terminal socket that was live drops without a reason
 * from our relay (a deploy swapping the Worker, a network blip), the panel
 * reconnects on its own after this delay; null once the reconnects are
 * spent, or when the relay said why it closed (that is shown instead).
 * A reconnect that drops before answering (attempt > 0) keeps backing off:
 * its panel was live, and a deploy can refuse the first tries.
 */
export function silentReconnectDelayMs(input: {
	readonly wasConnected: boolean;
	readonly reason?: string;
	readonly attempt: number;
}): number | null {
	if (!(input.wasConnected || input.attempt > 0) || input.reason?.trim())
		return null;
	return SILENT_RECONNECT_DELAYS_MS[input.attempt] ?? null;
}
