import { describe, expect, it } from "vitest";
import {
	contrastRatio,
	parseRgb,
	THEME_CONTRAST_PAIRS,
	themeContrastReport,
} from "./theme-contrast";

describe("contrast between theme colours (WCAG 2)", () => {
	it("reads rgb() and rgba() as the browser resolves them", () => {
		expect(parseRgb("rgb(255, 255, 255)")).toEqual([255, 255, 255, 1]);
		expect(parseRgb("rgba(0, 0, 0, 0.5)")).toEqual([0, 0, 0, 0.5]);
		expect(parseRgb("rgb(10 20 30 / 0.25)")).toEqual([10, 20, 30, 0.25]);
		expect(parseRgb("#fff")).toEqual([255, 255, 255, 1]);
		expect(parseRgb("#11223380")?.[3]).toBeCloseTo(0.5, 1);
		expect(parseRgb("oklab(0.5 0 0)")).toBeNull();
	});

	it("matches the reference ratios", () => {
		expect(contrastRatio([0, 0, 0, 1], [255, 255, 255, 1])).toBeCloseTo(21, 1);
		expect(contrastRatio([255, 255, 255, 1], [255, 255, 255, 1])).toBe(1);
		expect(
			contrastRatio([0x77, 0x77, 0x77, 1], [255, 255, 255, 1]),
		).toBeCloseTo(4.48, 1);
	});

	it("puts a see-through colour over its background first", () => {
		const half = contrastRatio([0, 0, 0, 0.5], [255, 255, 255, 1]);
		expect(half).toBeGreaterThan(3);
		expect(half).toBeLessThan(5);
	});

	it("passes AA at 4.5:1 for text and 3:1 for the accent, and warns below", () => {
		const report = themeContrastReport({
			text: "rgb(30, 30, 30)",
			muted: "rgb(170, 170, 170)",
			accent: "rgb(47, 111, 104)",
			bg: "rgb(247, 246, 243)",
			surface: "rgb(255, 255, 255)",
		});
		expect(report.map((row) => row.id)).toEqual(
			THEME_CONTRAST_PAIRS.map((pair) => pair.id),
		);
		const byId = Object.fromEntries(report.map((row) => [row.id, row]));
		expect(byId.text?.ok).toBe(true);
		expect(byId.muted?.ok).toBe(false);
		expect(byId.accent?.ok).toBe(true);
		expect(byId.accent?.needs).toBe(3);
		expect(byId.text?.needs).toBe(4.5);
	});

	it("leaves out a pair it cannot read", () => {
		const report = themeContrastReport({
			text: "rgb(0, 0, 0)",
			muted: "nonsense",
			accent: "rgb(0, 0, 255)",
			bg: "rgb(255, 255, 255)",
			surface: "rgb(255, 255, 255)",
		});
		expect(report.some((row) => row.id === "muted")).toBe(false);
	});

	it("measures a see-through page on the theme's base colour, not on white", () => {
		const look = {
			text: "#ffefd5",
			muted: "#c3b19a",
			accent: "#ff5a14",
			bg: "rgba(0, 0, 0, 0)",
			surface: "rgba(255, 239, 213, 0.06)",
		};
		expect(
			themeContrastReport({ ...look, base: "#0b0806" }).filter((r) => !r.ok),
		).toEqual([]);
		// A base the text does not read on is still reported.
		expect(
			themeContrastReport({ ...look, base: "#fff6e0" }).some((r) => !r.ok),
		).toBe(true);
		// With only a scene behind it there is no one colour to measure against.
		expect(themeContrastReport(look).map((r) => r.id)).not.toContain("text");
	});
});
