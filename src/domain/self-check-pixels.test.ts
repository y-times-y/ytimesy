import { describe, expect, it } from "vitest";
import {
	type Bitmap,
	contrast,
	dominantColor,
	type PixelChecks,
	pixelContrast,
} from "./self-check-pixels";

/** A width x height BGRA bitmap filled by `paint(x, y)` as [r, g, b]. */
function bitmap(
	width: number,
	height: number,
	paint: (x: number, y: number) => [number, number, number],
): Bitmap {
	const data = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const [r, g, b] = paint(x, y);
			const i = (y * width + x) * 4;
			data[i] = b;
			data[i + 1] = g;
			data[i + 2] = r;
			data[i + 3] = 255;
		}
	return { data, width, height };
}

describe("contrast on the pixels behind text", () => {
	it("computes WCAG ratios", () => {
		expect(contrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 0);
		expect(contrast([119, 119, 119], [255, 255, 255])).toBeCloseTo(4.48, 1);
	});

	it("finds the backdrop colour even with glyph pixels in the box", () => {
		const sky = bitmap(40, 20, (x, y) =>
			x > 10 && x < 14 && y > 5 && y < 15 ? [255, 255, 255] : [30, 20, 80],
		);
		const [r = 0, g = 0, b = 0] =
			dominantColor(sky, { x: 0, y: 0, w: 40, h: 20 }) ?? [];
		expect([Math.round(r), Math.round(g), Math.round(b)]).toEqual([30, 20, 80]);
	});

	it("flags light grey text drawn over a bright scene, which the CSS colours would call fine", () => {
		// The page's CSS says the sidebar is dark (#1a1033); the pixels show a pale sky.
		const scene = bitmap(100, 40, () => [200, 225, 245]);
		const checks: PixelChecks = {
			viewport: { width: 100, height: 40 },
			items: [
				{
					key: "contrast:sidebar a",
					label: 'sidebar a "Chats"',
					color: [171, 171, 171, 1],
					rect: { x: 4, y: 4, w: 60, h: 14 },
					need: 4.5,
				},
				{
					key: "contrast:sidebar b",
					label: 'sidebar b "Home"',
					color: [10, 10, 40, 1],
					rect: { x: 4, y: 20, w: 60, h: 14 },
					need: 4.5,
				},
			],
		};
		const found = pixelContrast(scene, checks);
		expect(found).toHaveLength(1);
		expect(found[0]?.key).toBe("contrast:sidebar a");
		expect(found[0]?.detail).toMatch(
			/reads at 1\.\d+:1 on the picture behind it/,
		);
	});

	it("maps CSS pixels to a bitmap taken at twice the density", () => {
		const picture = bitmap(200, 80, (x) =>
			x < 100 ? [255, 255, 255] : [0, 0, 0],
		);
		const found = pixelContrast(picture, {
			viewport: { width: 100, height: 40 },
			items: [
				{
					key: "k",
					label: "right text",
					color: [20, 20, 20, 1],
					rect: { x: 60, y: 5, w: 30, h: 10 },
					need: 4.5,
				},
			],
		});
		// The box sits over the black half only at 2x: dark text on black fails.
		expect(found).toHaveLength(1);
	});
});
