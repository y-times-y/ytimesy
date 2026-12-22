/**
 * How readable a theme is: the WCAG 2 contrast of its main colour pairs, as
 * Settings, Mods shows them. Text needs 4.5:1 (AA); the accent, used for
 * focus rings and controls, needs 3:1. Colours come in as the browser
 * resolves them (rgb(), rgba() or hex); anything else is left out.
 */
export type Rgba = readonly [number, number, number, number];

export type ThemeColors = {
	readonly text: string;
	readonly muted: string;
	readonly accent: string;
	readonly bg: string;
	readonly surface: string;
	/**
	 * What lies under a see-through page: the theme's base colour. A look that
	 * draws a scene behind the app makes the page transparent.
	 */
	readonly base?: string;
};

export const THEME_CONTRAST_PAIRS = [
	{ id: "text", label: "Text", fg: "text", bg: "bg", needs: 4.5 },
	{ id: "muted", label: "Secondary text", fg: "muted", bg: "bg", needs: 4.5 },
	{
		id: "surface",
		label: "Text on cards",
		fg: "text",
		bg: "surface",
		needs: 4.5,
	},
	{ id: "accent", label: "Accent", fg: "accent", bg: "bg", needs: 3 },
] as const satisfies readonly {
	id: string;
	label: string;
	fg: keyof ThemeColors;
	bg: keyof ThemeColors;
	needs: number;
}[];

export type ContrastRow = {
	readonly id: (typeof THEME_CONTRAST_PAIRS)[number]["id"];
	readonly label: string;
	readonly ratio: number;
	readonly needs: number;
	readonly ok: boolean;
};

export function parseRgb(value: string): Rgba | null {
	const text = value.trim().toLowerCase();
	const hex = /^#([0-9a-f]{3,8})$/.exec(text)?.[1];
	if (hex && [3, 4, 6, 8].includes(hex.length)) {
		const full =
			hex.length <= 4 ? [...hex].map((digit) => digit + digit).join("") : hex;
		const channel = (index: number) =>
			Number.parseInt(full.slice(index * 2, index * 2 + 2), 16);
		return [
			channel(0),
			channel(1),
			channel(2),
			full.length === 8 ? channel(3) / 255 : 1,
		];
	}
	const match = /^rgba?\(([^)]*)\)$/.exec(text);
	if (!match) return null;
	const parts = (match[1] ?? "")
		.split(/[\s,/]+/)
		.filter(Boolean)
		.map((part) =>
			part.endsWith("%") ? Number.parseFloat(part) / 100 : Number(part),
		);
	if (parts.length < 3 || parts.some((part) => !Number.isFinite(part)))
		return null;
	const [r, g, b, a = 1] = parts as [number, number, number, number?];
	return [r, g, b, a];
}

function over(top: Rgba, under: Rgba): Rgba {
	const a = top[3];
	return [
		top[0] * a + under[0] * (1 - a),
		top[1] * a + under[1] * (1 - a),
		top[2] * a + under[2] * (1 - a),
		1,
	];
}

function luminance([r, g, b]: Rgba) {
	const linear = (channel: number) => {
		const c = channel / 255;
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** The ratio of a colour over a background (a see-through colour is laid over it first). */
export function contrastRatio(fg: Rgba, bg: Rgba): number {
	const base = bg[3] < 1 ? over(bg, [255, 255, 255, 1]) : bg;
	const a = luminance(over(fg, base));
	const b = luminance(base);
	return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export function themeContrastReport(colors: ThemeColors): ContrastRow[] {
	const base = colors.base ? parseRgb(colors.base) : null;
	const page = parseRgb(colors.bg);
	const under = page && base ? over(page, base) : page;
	return THEME_CONTRAST_PAIRS.flatMap((pair) => {
		const fg = parseRgb(colors[pair.fg]);
		const own = parseRgb(colors[pair.bg]);
		if (!fg || !own || !under) return [];
		const bg = pair.bg === "bg" ? under : over(own, under);
		// Nothing solid to read against: only the scene, which is not one colour.
		if (pair.bg === "bg" && bg[3] === 0) return [];
		const ratio = Math.round(contrastRatio(fg, bg) * 100) / 100;
		return [
			{
				id: pair.id,
				label: pair.label,
				ratio,
				needs: pair.needs,
				ok: ratio >= pair.needs,
			},
		];
	});
}
