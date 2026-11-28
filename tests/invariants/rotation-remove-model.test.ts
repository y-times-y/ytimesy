import { expect, it } from "vitest";
import { exploreAllInterleavings } from "./bounded-explorer";
import { removeWhileRotatingModel } from "./rotation-remove-model";

/** ROT-03 (docs/invariants/crew-and-rotation.md): an account the person removed never serves another turn. */
it("ROT-03 counterexample: a turn start that activates the account between removal's two statements keeps it connected", () => {
	const result = exploreAllInterleavings(removeWhileRotatingModel());
	expect(result.complete).toBe(true);
	expect(
		result.shortestViolation.get("!removed-account-still-connected"),
	).toEqual([
		"the person removes X; the slot reads A",
		"a turn start activates X (X into the slot, A into X's row)",
		"removal deletes the waiting row with X's id",
	]);
});
