/** Backoff of the silent reconnects after a live socket drops (about 15 s in all). */
export const SILENT_RECONNECT_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000];

/**
 * When a desktop or terminal socket that was live drops without a reason
 * from our relay (a deploy swapping the Worker, a network blip), the panel
 * reconnects on its own after this delay; null once the reconnects are
 * spent, or when the relay said why it closed (that is shown instead).
 */
export function silentReconnectDelayMs(input: {
	readonly wasConnected: boolean;
	readonly reason?: string;
	readonly attempt: number;
}): number | null {
	if (!input.wasConnected || input.reason?.trim()) return null;
	return SILENT_RECONNECT_DELAYS_MS[input.attempt] ?? null;
}
