import { expect, it } from "vitest";
import { exploreAllInterleavings } from "./bounded-explorer";
import { referralResetModel } from "./usage-referral-model";

/** USG-01 and USG-02 (docs/invariants/usage-and-schema.md). */
const result = exploreAllInterleavings(referralResetModel());

it("USG-01 holds: one reward is spent for one reset, however the starts interleave", () => {
	expect(result.complete).toBe(true);
	expect(result.shortestViolation.has("!two-rewards-for-one-reset")).toBe(
		false,
	);
});

it("USG-02 counterexample: the second of two concurrent starts is refused although the first just reopened the window", () => {
	expect(result.shortestViolation.get("!refused-while-window-open")).toEqual([
		"turn start 1 reads the window exhausted",
		"turn start 2 reads the window exhausted",
		"turn start 1 spends the reward and resets the window (under the lock)",
		"turn start 2 re-reads under the lock, finds nothing to redeem and is refused",
	]);
});
