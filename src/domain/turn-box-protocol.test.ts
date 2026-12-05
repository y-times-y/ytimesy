import { expect, it } from "vitest";

it("rechecks a waiting claim often enough that a turn is picked up in well under a second", async () => {
	const { TURN_BOX_CLAIM_RECHECK_MS, TURN_BOX_CLAIM_WAIT_MS } = await import(
		"./turn-box-protocol"
	);
	// One poll per box looks at the queue: about 1000 / recheck queries a second per box. A turn waits
	// about half a recheck on average, so the interval is the pickup latency (measured 1.8 to 3.3 s at 2 s).
	expect(TURN_BOX_CLAIM_RECHECK_MS).toBeLessThanOrEqual(500);
	// Still bounded: no more than 100 checks per held poll, so an idle box stays cheap.
	expect(
		TURN_BOX_CLAIM_WAIT_MS / TURN_BOX_CLAIM_RECHECK_MS,
	).toBeLessThanOrEqual(100);
});
