/**
 * Whether a device is still the user's (not removed, not revoked), asked at
 * most once per short window per device, so a revoked computer's running
 * turn is refused within seconds without a database round trip for each of
 * its progress messages (a box sends one every 500 ms).
 */
export const DEVICE_CHECK_WINDOW_MS = 5_000;

export type DeviceCheck = (
	key: string,
	now: number,
	load: () => Promise<boolean>,
) => Promise<boolean>;

export function createDeviceCheck(
	windowMs = DEVICE_CHECK_WINDOW_MS,
): DeviceCheck {
	const seen = new Map<string, { at: number; answer: Promise<boolean> }>();
	return (key, now, load) => {
		const known = seen.get(key);
		if (known && now - known.at < windowMs && now >= known.at)
			return known.answer;
		const answer = load();
		seen.set(key, { at: now, answer });
		// A failed check is not remembered: the next message asks again.
		answer.catch(() => {
			if (seen.get(key)?.answer === answer) seen.delete(key);
		});
		if (seen.size > 1_000)
			for (const [other, entry] of seen)
				if (now - entry.at >= windowMs) seen.delete(other);
		return answer;
	};
}

/** One cache per edge's operations object (a Worker isolate serves many requests). */
const byOps = new WeakMap<object, DeviceCheck>();
export function deviceCheckFor(ops: object): DeviceCheck {
	let check = byOps.get(ops);
	if (!check) {
		check = createDeviceCheck();
		byOps.set(ops, check);
	}
	return check;
}
