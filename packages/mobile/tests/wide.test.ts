import { describe, expect, it } from "vitest";
import { isWide, SIDE_WIDTH } from "@/lib/wide";

describe("the sidebar stays beside the thread", () => {
	it.each([
		["iPad Pro 13", 1032, 1376],
		["iPad Pro 13 on its side", 1376, 1032],
		["iPad mini", 744, 1133],
		["iPhone Duo, open", 951, 669],
	])("on an %s", (_, width, height) => {
		expect(isWide(width, height)).toBe(true);
		// The thread keeps at least the width of a phone.
		expect(width - SIDE_WIDTH).toBeGreaterThanOrEqual(390);
	});
	it.each([
		["iPhone 16 Pro", 402, 874],
		["iPhone 16 Pro Max on its side", 956, 440],
		["iPhone Duo, closed", 466, 678],
		["iPhone Duo, open and turned", 669, 951],
		["iPad in a third of its screen", 375, 1032],
	])("but not on an %s", (_, width, height) => {
		expect(isWide(width, height)).toBe(false);
	});
});
