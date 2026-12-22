/**
 * How each world opens over the page: the part of it that shows at `t` (0 to
 * 1), as an SVG path for `clip-path: path()`. Pure, so a test can check that
 * every one starts empty and ends covering the whole page.
 */
export type Reveal = "dots" | "slashes" | "sun" | "pixels" | "wave" | "dither";

const clamp = (value: number) => Math.max(0, Math.min(1, value));
const easeOut = (t: number) => 1 - (1 - t) ** 3;
const easeInOut = (t: number) =>
	t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
const n = (value: number) => Math.round(value * 10) / 10;

const rect = (x: number, y: number, w: number, h: number) =>
	`M${n(x)} ${n(y)}h${n(w)}v${n(h)}h${n(-w)}Z`;
const circle = (x: number, y: number, r: number) =>
	`M${n(x - r)} ${n(y)}a${n(r)} ${n(r)} 0 1 0 ${n(2 * r)} 0a${n(r)} ${n(r)} 0 1 0 ${n(-2 * r)} 0Z`;

/** 4x4 ordered dither: the order a printed gradient fills its cells in. */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** Cells of one size over the page; full rows are joined, so the path stays short. */
function cells(
	w: number,
	h: number,
	size: number,
	draw: (cx: number, cy: number, col: number, row: number) => string,
) {
	let path = "";
	for (let row = 0; row * size < h; row++)
		for (let col = 0; col * size < w; col++)
			path += draw((col + 0.5) * size, (row + 0.5) * size, col, row);
	return path;
}

const SHAPES: Record<Reveal, (t: number, w: number, h: number) => string> = {
	// Printed dots swell until they touch, spreading from the middle.
	dots(t, w, h) {
		const size = Math.max(30, w / 44);
		const far = Math.hypot(w / 2, h / 2);
		return cells(w, h, size, (cx, cy) => {
			const away = Math.hypot(cx - w / 2, cy - h * 0.4) / far;
			const own = clamp((t * 1.9 - away * 0.9) / 0.9);
			return own > 0 ? circle(cx, cy, own * size * 0.75) : "";
		});
	},
	// Four slanted panels slam in from alternate sides, one after another.
	slashes(t, w, h) {
		const lean = h * 0.22;
		const step = (w + lean) / 4;
		let path = "";
		for (let i = 0; i < 4; i++) {
			const own = easeOut(clamp((t - i * 0.16) / 0.5));
			if (own <= 0) continue;
			const x = i * step - lean;
			const from = i % 2 ? h * (1 - own) : 0;
			const to = i % 2 ? h : h * own;
			const at = (y: number) => x + lean * (1 - y / h);
			path += `M${n(at(from))} ${n(from)}L${n(at(from) + step + 1)} ${n(from)}L${n(at(to) + step + 1)} ${n(to)}L${n(at(to))} ${n(to)}Z`;
		}
		return path;
	},
	// The low sun on the right grows over everything.
	sun(t, w, h) {
		const r = easeInOut(t) * Math.hypot(w * 0.9, h * 0.62);
		return r > 0 ? circle(w * 0.9, h * 0.42, r) : "";
	},
	// An iris of big square pixels, in steps, as old games change rooms.
	pixels(t, w, h) {
		const size = Math.max(40, w / 26);
		const r = (Math.round(t * 18) / 18) * (Math.hypot(w / 2, h * 0.6) + size);
		return cells(w, h, size, (cx, cy, col, row) =>
			r > 0 && Math.hypot(cx - w / 2, cy - h * 0.4) <= r
				? rect(col * size, row * size, size + 0.5, size + 0.5)
				: "",
		);
	},
	// The sea comes up the page behind a curling crest.
	wave(t, w, h) {
		if (t <= 0) return "";
		const swell = h * 0.16;
		const top = h + swell - easeInOut(t) * (h + 2 * swell);
		const count = 5;
		const step = w / count;
		let path = `M0 ${n(h)}V${n(top)}`;
		for (let i = 0; i < count; i++) {
			const x = i * step;
			const high = swell * (0.55 + 0.45 * Math.sin(i * 2.1 + t * 5));
			path += `C${n(x + step * 0.35)} ${n(top + high * 0.3)} ${n(x + step * 0.45)} ${n(top - high)} ${n(x + step * 0.8)} ${n(top - high * 0.75)}S${n(x + step * 0.8)} ${n(top)} ${n(x + step)} ${n(top)}`;
		}
		return `${path}V${n(h)}Z`;
	},
	// A printed gradient climbs from the ground up.
	dither(t, w, h) {
		const size = Math.max(24, w / 56);
		return cells(w, h, size, (_cx, cy, col, row) => {
			const own = t * 1.7 - (1 - cy / h) * 0.7;
			return own > ((BAYER[(row % 4) * 4 + (col % 4)] ?? 0) + 0.5) / 16
				? rect(col * size, row * size, size + 0.5, size + 0.5)
				: "";
		});
	},
};

/** The visible part of a world at `t`; empty at 0, everything at 1. */
export function revealPath(kind: Reveal, t: number, w: number, h: number) {
	if (t <= 0) return "";
	if (t >= 1) return rect(0, 0, w, h);
	return SHAPES[kind](t, w, h);
}
