import { describe, expect, it } from "vitest";
import { exploreAllInterleavings } from "./bounded-explorer";
import { objectHandoffModel } from "./turn-object-handoff-model";

/** TURN-06 (docs/invariants/turn-lifecycle.md): a turn handed to its chat's object is run, never lost to lease expiry. */
describe("hand-off to the chat object through the admission job (no same-lease retry)", () => {
	const result = exploreAllInterleavings(
		objectHandoffModel({ callerRetriesSameLease: false }),
	);

	it("TURN-06 counterexample: a failed hand-off the object did store strands the reclaimed turn until it fails", () => {
		expect(result.complete).toBe(true);
		expect(result.shortestViolation.get("!handed-off-turn-failed")).toEqual([
			"admission claims the turn (lease 1)",
			"the object stores lease 1, then the call fails (reset by a deploy)",
			"admission releases lease 1 (queued again)",
			"admission claims the turn (lease 2)",
			"the object holds lease 1 and answers false for lease 2",
			"the object's step finds lease 1 gone and ends its loop",
			"a minute passes with no renewal",
			"a minute passes with no renewal",
			"a minute passes with no renewal",
			"the lease sweep fails the turn (worker disconnected)",
		]);
	});
});

describe("hand-off from the web Worker (startQueuedTurnsDirectly retries once with the same lease)", () => {
	it("has no counterexample when only one reply is lost", () => {
		const result = exploreAllInterleavings(
			objectHandoffModel({ callerRetriesSameLease: true }),
		);
		expect(result.complete).toBe(true);
		expect([...result.shortestViolation.keys()]).toEqual([]);
	});
});
