/**
 * Contrast measured on the pixels that are really drawn behind a piece of
 * text (a gradient, a scene, a sprite), not on the CSS colours the page
 * reports: the CSS says "dark purple" where the picture shows a bright sky.
 * Pure arithmetic over a BGRA bitmap, shared by the app's main process
 * (which has the window's picture) and its tests.
 */

/** One piece of text the page could not judge from its CSS alone. */
export type PixelCheck = {
	readonly key: string;
	/** A short name for the element, for the finding's text. */
	readonly label: string;
	/** The text colour as the page computed it (r, g, b, a). */
	readonly color: readonly [number, number, number, number];
	/** Its box, in the page's CSS pixels. */
	readonly rect: {
		readonly x: number;
		readonly y: number;
		readonly w: number;
		readonly h: number;
	};
	/** The ratio it needs: 4.5, or 3 for large text. */
	readonly need: number;
};

export type PixelChecks = {
	/** The page's size in CSS pixels when the boxes were measured. */
	readonly viewport: { readonly width: number; readonly height: number };
	readonly items: readonly PixelCheck[];
};

export type Bitmap = {
	/** BGRA, 4 bytes a pixel (Electron's NativeImage.toBitmap()). */
	readonly data: Uint8Array;
	readonly width: number;
	readonly height: number;
};

function channel(value: number) {
	const c = value / 255;
	return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(r: number, g: number, b: number) {
	return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrast(
	a: readonly [number, number, number],
	b: readonly [number, number, number],
) {
	const la = luminance(...a);
	const lb = luminance(...b);
	return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * The colour most of a box's pixels have: the backdrop, since the glyphs are
 * a minority of the box. Pixels are grouped by their top four bits per
 * channel and the fullest group is averaged.
 */
export function dominantColor(
	bitmap: Bitmap,
	box: { x: number; y: number; w: number; h: number },
): [number, number, number] | null {
	const x0 = Math.max(0, Math.floor(box.x));
	const y0 = Math.max(0, Math.floor(box.y));
	const x1 = Math.min(bitmap.width, Math.ceil(box.x + box.w));
	const y1 = Math.min(bitmap.height, Math.ceil(box.y + box.h));
	if (x1 <= x0 || y1 <= y0) return null;
	const groups = new Map<
		number,
		{ n: number; r: number; g: number; b: number }
	>();
	for (let y = y0; y < y1; y++)
		for (let x = x0; x < x1; x++) {
			const i = (y * bitmap.width + x) * 4;
			const b = bitmap.data[i] ?? 0;
			const g = bitmap.data[i + 1] ?? 0;
			const r = bitmap.data[i + 2] ?? 0;
			const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
			const group = groups.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
			group.n++;
			group.r += r;
			group.g += g;
			group.b += b;
			groups.set(key, group);
		}
	let best: { n: number; r: number; g: number; b: number } | null = null;
	for (const group of groups.values())
		if (!best || group.n > best.n) best = group;
	if (!best) return null;
	return [best.r / best.n, best.g / best.n, best.b / best.n];
}

/** What the person sees: text of a colour over what is really behind it. */
export function pixelContrast(bitmap: Bitmap, checks: PixelChecks) {
	const scale = bitmap.width / Math.max(1, checks.viewport.width);
	const findings: { key: string; detail: string }[] = [];
	for (const item of checks.items) {
		const back = dominantColor(bitmap, {
			x: item.rect.x * scale,
			y: item.rect.y * scale,
			w: item.rect.w * scale,
			h: item.rect.h * scale,
		});
		if (!back) continue;
		const [r, g, b, a] = item.color;
		const text: [number, number, number] = [
			r * a + back[0] * (1 - a),
			g * a + back[1] * (1 - a),
			b * a + back[2] * (1 - a),
		];
		const ratio = contrast(text, back);
		if (ratio + 0.005 < item.need)
			findings.push({
				key: item.key,
				detail: `${item.label} reads at ${Math.round(ratio * 100) / 100}:1 on the picture behind it (needs ${item.need}:1): text rgb(${text.map(Math.round).join(", ")}) on rgb(${back.map(Math.round).join(", ")}).`,
			});
	}
	return findings;
}
