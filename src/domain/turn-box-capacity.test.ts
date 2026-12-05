import { expect, it } from "vitest";
import {
	DEFAULT_TURN_BOX_CAPACITY,
	MAX_TURN_BOX_CAPACITY,
	turnBoxCapacity,
} from "./turn-box-capacity";

it("defaults to 24 turns per box, which two boxes at 6 each (12) was far below for a 100-user burst", () => {
	expect(DEFAULT_TURN_BOX_CAPACITY).toBe(24);
	expect(turnBoxCapacity(undefined)).toBe(24);
	expect(DEFAULT_TURN_BOX_CAPACITY).toBeLessThanOrEqual(MAX_TURN_BOX_CAPACITY);
});

it("takes an explicit setting from 1 to the maximum and refuses the rest", () => {
	expect(turnBoxCapacity("1")).toBe(1);
	expect(turnBoxCapacity("32")).toBe(32);
	for (const bad of ["0", "33", "-1", "2.5", "abc", ""])
		expect(() => turnBoxCapacity(bad), bad).toThrow("between 1 and 32");
});
