import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import {
	binaryDigits,
	RAIN_LAYOUT_WEB,
	RAIN_LAYOUTS,
	RAIN_LINES,
	type RainLayout,
	rainColumns,
	rainSegments,
	seeded,
} from "./binary-pattern";
import { BINARY_RAIN_ON_WEB, BinaryRain } from "./binary-rain";
import { BinaryRainView } from "./binary-rain-view";

const here = (file: string) => new URL(file, import.meta.url);
const read = (file: string) => readFileSync(here(file), "utf8");

it("a seed always gives the same digits, and only 1 and 0", () => {
	expect(binaryDigits(5, 200)).toBe(binaryDigits(5, 200));
	expect(binaryDigits(5, 200)).not.toBe(binaryDigits(6, 200));
	expect(binaryDigits(5, 200)).toMatch(/^[01]{200}$/);
	const a = seeded(9);
	const b = seeded(9);
	expect([a(), a(), a()]).toEqual([b(), b(), b()]);
});

it("the rain is on for the web, and nothing in it is random at render", () => {
	expect(BINARY_RAIN_ON_WEB).toBe(true);
	for (const file of [
		"binary-pattern.ts",
		"binary-rain-view.tsx",
		"binary-rain.tsx",
	])
		expect(read(file)).not.toMatch(/Math\.random|Date\.now|new Date/);
});

for (const [name, layout] of Object.entries(RAIN_LAYOUTS) as [
	string,
	RainLayout,
][]) {
	it(`${name}: the same markup on every render, aria-hidden, the layout's column count`, () => {
		expect(rainColumns(layout)).toEqual(rainColumns(layout));
		expect(rainColumns(layout)).toHaveLength(layout.columns);
		const first = renderToStaticMarkup(<BinaryRainView layout={layout} />);
		expect(renderToStaticMarkup(<BinaryRainView layout={layout} />)).toBe(
			first,
		);
		expect(first).toContain('aria-hidden="true"');
		expect(first).not.toMatch(/NaN|undefined/);
		expect(first.match(/<pre /g)).toHaveLength(layout.columns);
	});

	it(`${name}: every step lands on the layout's beat`, () => {
		for (const column of rainColumns(layout)) {
			expect(Number.isInteger(column.delay / layout.beat)).toBe(true);
			expect(column.delay).toBeLessThanOrEqual(0);
			expect(Math.abs(column.delay % layout.beat)).toBe(0);
			// One line per step: RAIN_LINES steps, each a whole number of beats.
			expect(column.seconds % (RAIN_LINES * layout.beat)).toBe(0);
		}
	});

	it(`${name}: a few lit digits, only a rare accent`, () => {
		const columns = rainColumns(layout);
		const marks = columns.flatMap((c) => [...c.marks.values()]);
		expect(marks.filter((m) => m === "lit").length).toBeGreaterThan(
			columns.length,
		);
		const accents = marks.filter((m) => m === "accent").length;
		expect(accents).toBeGreaterThan(0);
		expect(accents).toBeLessThan(columns.length / 2);
		for (const column of columns) {
			const text = rainSegments(column)
				.map((s) => s.text)
				.join("");
			expect(text.split("\n").filter(Boolean)).toHaveLength(
				column.bits.length * 2,
			);
		}
	});
}

it("a layered layout animates only its layers, never a column", () => {
	const layered = Object.values(RAIN_LAYOUTS).filter((l) => l.layers > 0);
	expect(layered.length).toBeGreaterThan(0);
	for (const layout of layered) {
		const html = renderToStaticMarkup(<BinaryRainView layout={layout} />);
		expect(html.match(/class="binary-rain-layer"/g)).toHaveLength(
			layout.layers,
		);
		expect(html).not.toMatch(/<pre [^>]*animation/);
		const columns = rainColumns(layout);
		// Columns alternate between the layers, so neighbours drift apart.
		expect(new Set(columns.map((c) => c.layer)).size).toBe(layout.layers);
	}
});

it("the CSS moves smoothly, pauses when hidden, and sits still for reduced motion", () => {
	const css = read("binary-design.css");
	expect(css).toContain("binary-rain-fall linear infinite");
	expect(css).not.toContain("steps(");
	expect(css).toContain("html[data-binary-paused] .binary-rain-col");
	expect(css).toContain("html[data-binary-paused] .binary-rain-layer");
	const block = css.slice(css.indexOf("prefers-reduced-motion"));
	expect(block).toContain("animation: none");
	expect(css).not.toMatch(/will-change|setInterval/);
});

it("uses only the brand's facet grays, white, the app's accent and the page black", () => {
	const css = read("binary-design.css");
	const hex = new Set(
		[...css.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0].toLowerCase()),
	);
	const allowedHex = new Set([
		"#f2f2f0",
		"#a7a7a5",
		"#d0d0ce",
		"#bcbcba",
		"#ffffff",
		"#050505",
		"#3b82f6",
	]);
	for (const h of hex) expect(allowedHex.has(h)).toBe(true);
	// The same palette written as rgb(): facet grays, white, the accent, black.
	const allowedRgb = new Set([
		"167 167 165",
		"188 188 186",
		"208 208 206",
		"255 255 255",
		"59 130 246",
		"5 5 5",
	]);
	const rgbs = [...css.matchAll(/rgb\(\s*(\d+) (\d+) (\d+)/g)];
	expect(rgbs.length).toBeGreaterThan(0);
	for (const m of rgbs)
		expect(allowedRgb.has(`${m[1]} ${m[2]} ${m[3]}`)).toBe(true);
	expect(css).not.toMatch(/\b(hsl|hsla|oklch|oklab|lab|lch|color)\(/);
});

it("the web layout is the cheap one: two layers, smooth on the compositor, no per-column animation", () => {
	expect(RAIN_LAYOUT_WEB.layers).toBe(2);
	expect(RAIN_LAYOUT_WEB.beat).toBeLessThanOrEqual(1);
});

it("is lazy, web-only and never in the desktop-only screens", () => {
	const rain = read("binary-rain.tsx");
	expect(rain).toMatch(/import\("\.\/binary-rain-view"\)/);
	// The view is never imported statically, so it stays out of the entry chunk.
	expect(rain).not.toMatch(/^import .* from "\.\/binary-rain-view"/m);
	const route = readFileSync(
		new URL("../../../routes/auth/$path.tsx", import.meta.url),
		"utf8",
	);
	expect(route).toContain("<BinaryRain />");
});

it("the rain renders nothing before hydration, so server and client match", () => {
	expect(renderToStaticMarkup(<BinaryRain />)).toBe("");
});
