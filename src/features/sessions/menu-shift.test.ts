import { expect, it } from "vitest";
import { menuEdges, menuShift, menuSide } from "./menu-shift";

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

it("opens above a button at the bottom of the screen", () => {
	// 2026-12-28: a new person's repository list had 54 px under the composer.
	expect(menuSide({ top: 797, bottom: 830, viewport: 900 })).toBe("top");
	expect(menuSide({ top: 726, bottom: 760, viewport: 844 })).toBe("top");
});

it("opens below wherever there is room for its list", () => {
	expect(menuSide({ top: 380, bottom: 400, viewport: 844 })).toBe("bottom");
	expect(menuSide({ top: 100, bottom: 130, viewport: 400 })).toBe("bottom");
});

it("ends a menu above the cookie banner, so its last rows can be reached", () => {
	// 2026-12-29: on a phone the banner covered a new person's last repositories.
	expect(menuEdges("136px")).toEqual({
		top: 12,
		left: 12,
		right: 12,
		bottom: 148,
	});
	expect(menuEdges("")).toEqual({ top: 12, left: 12, right: 12, bottom: 12 });
});
