import { expect, it } from "vitest";
import { menuShift } from "./menu-shift";

it("moves a menu left when it would leave a phone's screen", () => {
	// 2026-12-28: the branch menu spanned 195 to 515 px of a 390 px screen.
	expect(menuShift({ left: 195, width: 320, viewport: 390 })).toBe(-137);
	expect(menuShift({ left: 40, width: 366, viewport: 390 })).toBe(-28);
});

it("leaves a menu that fits where its button is", () => {
	expect(menuShift({ left: 500, width: 380, viewport: 1440 })).toBe(0);
});

it("never moves a menu past the left edge", () => {
	expect(menuShift({ left: 20, width: 500, viewport: 390 })).toBe(-8);
});
