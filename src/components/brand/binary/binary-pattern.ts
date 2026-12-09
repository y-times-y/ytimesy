/**
 * The binary design's data: the 1 and 0 patterns are FIXED (seeded), never
 * random at render, so the server render and the first client render of any
 * binary component are the same markup and nothing snaps or mismatches.
 */

/** A small seeded generator (mulberry32): the same seed gives the same run. */
export function seeded(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** `length` characters, each "1" or "0". */
export function binaryDigits(seed: number, length: number): string {
	const next = seeded(seed);
	let out = "";
	for (let i = 0; i < length; i++) out += next() < 0.5 ? "0" : "1";
	return out;
}

export type RainMark = "lit" | "accent";

export type RainColumn = {
	/** Where the column sits across the width, 0 to 100. */
	left: number;
	/** Seconds for one loop: slow. */
	seconds: number;
	/** A negative start, so columns are not in step. */
	delay: number;
	reverse: boolean;
	/** The layer that carries the column, or -1 when the column moves itself. */
	layer: number;
	/** Brand tint, 0 to 2 (facet grays, dim to bright). */
	tint: 0 | 1 | 2;
	/** One half of the column: the digits, one per line. */
	bits: string;
	/** Digits that catch the light (white) and the rare accent, by index. */
	marks: ReadonlyMap<number, RainMark>;
};

/** Lines in one half of a column; the column draws it twice and loops by half. */
export const RAIN_LINES = 72;

export type RainLayout = {
	columns: number;
	/**
	 * 0: every column moves itself (its own speed and direction).
	 * N: N layers, each moved by ONE animation that carries its columns
	 * (even layers fall, odd layers rise); columns alternate between layers.
	 */
	layers: number;
	/** Seconds per step: the page redraws once per beat, however many columns. */
	beat: number;
};

/**
 * The layouts measured (idle CPU, 20 s, hidden Chrome; see the PR). The web
 * uses `twoLayersLively`: `twoLayersSlow` (a line every 3 s) looked stalled.
 */
export const RAIN_LAYOUTS = {
	desktop: { columns: 30, layers: 0, beat: 1 },
	trimmed: { columns: 18, layers: 0, beat: 2 },
	twoLayers: { columns: 24, layers: 2, beat: 2 },
	oneLayer: { columns: 24, layers: 1, beat: 2 },
	twoLayersSlow: { columns: 24, layers: 2, beat: 3 },
	/** Smooth (compositor-moved) at 36 px a second: reads as rain, one animation per layer. */
	twoLayersLively: { columns: 24, layers: 2, beat: 0.5 },
	oneLayerSlowest: { columns: 24, layers: 1, beat: 4 },
} as const satisfies Record<string, RainLayout>;

/** The layout the web uses. */
export const RAIN_LAYOUT_WEB: RainLayout = RAIN_LAYOUTS.twoLayersLively;

/** A column loops in 72, 144 or 216 beats: one line per 1, 2 or 3 beats. */
const SPEEDS = [1, 2, 3] as const;

/** The fixed rain: the same columns on every render. */
export function rainColumns(
	layout: RainLayout = RAIN_LAYOUTS.desktop,
	seed = 20260,
): RainColumn[] {
	const next = seeded(seed);
	return Array.from({ length: layout.columns }, (_, index) => {
		const marks = new Map<number, RainMark>();
		for (let k = 0; k < 3; k++)
			marks.set(Math.floor(next() * RAIN_LINES), "lit");
		// A rare accent: about one column in four has one digit of blue.
		const accented = next() < 0.25;
		const accentAt = Math.floor(next() * RAIN_LINES);
		if (accented) marks.set(accentAt, "accent");
		const speed = SPEEDS[Math.floor(next() * SPEEDS.length)] as number;
		const layered = layout.layers > 0;
		const seconds = RAIN_LINES * layout.beat * (layered ? 1 : speed);
		// A whole number of beats, so every step stays on the shared beat.
		const delay = 0 - Math.floor(next() * RAIN_LINES) * layout.beat;
		const layer = layered ? index % layout.layers : -1;
		return {
			left: (index / (layout.columns - 1)) * 100,
			seconds,
			delay,
			reverse: layered ? layer % 2 === 1 : index % 2 === 1,
			layer,
			tint: Math.floor(next() * 3) as 0 | 1 | 2,
			bits: binaryDigits(Math.floor(next() * 2 ** 31), RAIN_LINES),
			marks,
		};
	});
}

export type RainSegment = { text: string; mark?: RainMark };

/**
 * A column's text as segments: each digit on its own line, a marked digit in
 * a segment of its own, the whole half twice so the loop has no seam.
 */
export function rainSegments(column: RainColumn): RainSegment[] {
	const out: RainSegment[] = [];
	for (let half = 0; half < 2; half++) {
		let plain = "";
		for (let i = 0; i < column.bits.length; i++) {
			const digit = `${column.bits[i]}\n`;
			const mark = column.marks.get(i);
			if (mark) {
				if (plain) out.push({ text: plain });
				plain = "";
				out.push({ text: digit, mark });
			} else plain += digit;
		}
		if (plain) out.push({ text: plain });
	}
	return out;
}
