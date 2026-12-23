import { setTimeout as delay } from "node:timers/promises";
import { FreestyleApiError } from "freestyle";

/**
 * Whether the provider says that a VM does not exist: its own 404 for that id,
 * twice (a read right after a change was seen to answer 404 once for a VM that
 * was there). Anything else, an unreachable provider too, is no.
 */
export async function providerSaysGone(
	read: () => Promise<unknown>,
	pauseMs = 2_000,
): Promise<boolean> {
	for (let asked = 0; asked < 2; asked++) {
		if (asked) await delay(pauseMs);
		try {
			await read();
			return false;
		} catch (error) {
			if (!(error instanceof FreestyleApiError && error.status === 404))
				return false;
		}
	}
	return true;
}
