/**
 * The app's built-in light look, made from its own (dark) CSS: every colour
 * in every rule gets a light counterpart, in a rule keyed on
 * `html[data-app-scheme="light"]` inside the same media queries. A theme mod
 * with `"scheme": "light"` turns it on, so a light theme only sets its
 * colours (--app-canvas, --app-ink, --app-accent) and needs no overrides.
 *
 * - Neutral greys swap ends: dark backgrounds become near white (raised ones
 *   a step darker), light text becomes near black.
 * - See-through white (hovers, borders) becomes see-through black.
 * - Bright coloured text is darkened to read on white; dark coloured tints
 *   (diff rows, badges) become light tints. Solid colours stay.
 * - Shadows are softer.
 *
 * `scripts/generate-light-scheme.ts` writes the sheet
 * (src/features/mods/light-scheme.css); a test fails when it is stale.
 */

export const LIGHT_SCHEME_ATTRIBUTE = "data-app-scheme";
const SCOPE = `[${LIGHT_SCHEME_ATTRIBUTE}="light"]`;

type Role = "fg" | "bg" | "shadow";
type Rgba = [number, number, number, number];

// --- colour maths (sRGB <-> OKLCH) -----------------------------------------

const toLinear = (c: number) => {
	const v = c / 255;
	return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (v: number) => {
	const c = v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
	return Math.max(0, Math.min(255, Math.round(c * 255)));
};

function toOklch([r, g, b]: Rgba): [number, number, number] {
	const [lr, lg, lb] = [toLinear(r), toLinear(g), toLinear(b)];
	const l = Math.cbrt(
		0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb,
	);
	const m = Math.cbrt(
		0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb,
	);
	const s = Math.cbrt(
		0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb,
	);
	const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
	const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
	const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
	return [L, Math.hypot(A, B), Math.atan2(B, A)];
}

function fromOklch(L: number, C: number, H: number): [number, number, number] {
	const A = C * Math.cos(H);
	const B = C * Math.sin(H);
	const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
	const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
	const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
	return [
		fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
		fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
		fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
	];
}

// --- reading and writing colours --------------------------------------------

function parseColor(text: string): Rgba | null {
	const value = text.trim().toLowerCase();
	if (value === "white") return [255, 255, 255, 1];
	if (value === "black") return [0, 0, 0, 1];
	const hex = /^#([0-9a-f]{3,8})$/.exec(value)?.[1];
	if (hex) {
		if (![3, 4, 6, 8].includes(hex.length)) return null;
		const full =
			hex.length <= 4 ? [...hex].map((digit) => digit + digit).join("") : hex;
		const at = (i: number) => Number.parseInt(full.slice(i * 2, i * 2 + 2), 16);
		return [at(0), at(1), at(2), full.length === 8 ? at(3) / 255 : 1];
	}
	const fn = /^(rgba?|oklch)\(([^)]*)\)$/.exec(value);
	if (!fn) return null;
	const parts = (fn[2] ?? "").split(/[\s,/]+/).filter(Boolean);
	const number = (part: string | undefined, scale: number) =>
		part === undefined
			? Number.NaN
			: part.endsWith("%")
				? (Number.parseFloat(part) / 100) * scale
				: Number(part);
	if (fn[1] === "oklch") {
		const L = number(parts[0], 1);
		const C = number(parts[1], 0.4);
		const H = parts[2] === "none" ? 0 : Number.parseFloat(parts[2] ?? "0");
		const a = parts[3] === undefined ? 1 : number(parts[3], 1);
		if (![L, C, H, a].every(Number.isFinite)) return null;
		return [...fromOklch(L, C, (H * Math.PI) / 180), a];
	}
	const [r, g, b] = [0, 1, 2].map((i) => number(parts[i], 255));
	const a = parts[3] === undefined ? 1 : number(parts[3], 1);
	if (![r, g, b, a].every((n) => Number.isFinite(n))) return null;
	return [r as number, g as number, b as number, a];
}

const hex2 = (n: number) => Math.round(n).toString(16).padStart(2, "0");
function format([r, g, b, a]: Rgba) {
	if (a >= 1) return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
	return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${Math.round(a * 1000) / 1000})`;
}

/** One colour's light counterpart, by what it paints. */
export function lightColor(text: string, role: Role): string {
	const color = parseColor(text);
	if (!color) return text;
	const [r, g, b, a] = color;
	const grey = Math.max(r, g, b) - Math.min(r, g, b) < 12;
	if (grey) {
		const v = (r + g + b) / 3;
		if (a < 1 && v >= 200) return format([0, 0, 0, a]);
		if (a < 1 && v <= 40)
			return format([0, 0, 0, role === "shadow" ? a * 0.35 : a]);
		if (role === "shadow" && v <= 40) return format([0, 0, 0, 0.35]);
		const next =
			role === "fg" ? Math.max(20, 255 - v) : v < 48 ? 255 - v * 0.45 : 255 - v;
		return format([next, next, next, a]);
	}
	const [L, C, H] = toOklch(color);
	if (role === "fg" && L > 0.58)
		return format([
			...fromOklch(Math.max(0.42, Math.min(0.58, 1.2 - L)), C, H),
			a,
		]);
	if (role === "bg" && L < 0.5)
		return format([...fromOklch(1 - L * 0.35, C * 0.6, H), a]);
	return text;
}

const COLOR =
	/#[0-9a-fA-F]{3,8}(?![\w-])|\b(?:rgba?|oklch)\([^()]*\)|(?<![\w-])(?:white|black)(?![\w-])/g;

function roleOf(property: string, value: string): Role {
	if (/shadow|^filter$/.test(property)) return "shadow";
	if (/^background/.test(property)) return "bg";
	if (property.startsWith("--")) {
		if (/shadow/.test(property)) return "shadow";
		const first = parseColor(value.match(COLOR)?.[0] ?? "");
		if (!first) return "fg";
		return (first[0] + first[1] + first[2]) / 3 > 127 && first[3] >= 1
			? "fg"
			: "bg";
	}
	return "fg";
}

/** A declaration's value with its colours made light; null when it has none to change. */
export function lightDeclarationValue(
	property: string,
	value: string,
): string | null {
	if (!COLOR.test(value)) return null;
	COLOR.lastIndex = 0;
	const role = roleOf(property.trim().toLowerCase(), value);
	const next = value.replace(COLOR, (color) => lightColor(color, role));
	return next === value ? null : next;
}

// --- a small CSS reader (the app's CSS has no nesting) ----------------------

type Node =
	| { kind: "rule"; selector: string; body: string }
	| { kind: "group"; prelude: string; children: Node[] };

/** Index just past the block that opens at `open` (strings respected). */
function blockEnd(css: string, open: number) {
	let depth = 0;
	let quote: string | null = null;
	for (let i = open; i < css.length; i++) {
		const char = css[i];
		if (quote) {
			if (char === "\\") i++;
			else if (char === quote) quote = null;
		} else if (char === '"' || char === "'") quote = char;
		else if (char === "{") depth++;
		else if (char === "}" && --depth === 0) return i + 1;
	}
	return css.length;
}

const GROUPS = /^@(media|supports|container|layer)\b/i;

function parse(css: string): Node[] {
	const nodes: Node[] = [];
	let i = 0;
	while (i < css.length) {
		const open = css.indexOf("{", i);
		const semi = css.indexOf(";", i);
		if (open === -1) break;
		const head = css.slice(i, open).trim();
		if (head.startsWith("@") && semi !== -1 && semi < open) {
			i = semi + 1;
			continue;
		}
		const end = blockEnd(css, open);
		const inner = css.slice(open + 1, end - 1);
		if (head.startsWith("@")) {
			if (GROUPS.test(head))
				nodes.push({ kind: "group", prelude: head, children: parse(inner) });
		} else if (head) nodes.push({ kind: "rule", selector: head, body: inner });
		i = end;
	}
	return nodes;
}

function splitTop(text: string, separator: string) {
	const parts: string[] = [];
	let depth = 0;
	let quote: string | null = null;
	let start = 0;
	for (let i = 0; i < text.length; i++) {
		const char = text[i];
		if (quote) {
			if (char === "\\") i++;
			else if (char === quote) quote = null;
		} else if (char === '"' || char === "'") quote = char;
		else if (char === "(" || char === "[") depth++;
		else if (char === ")" || char === "]") depth--;
		else if (char === separator && depth === 0) {
			parts.push(text.slice(start, i));
			start = i + 1;
		}
	}
	parts.push(text.slice(start));
	return parts;
}

/** Rules the app already wrote for a light look of its own. */
const ALREADY_LIGHT = /data-theme=["']?light|\.light\b/;

/**
 * A region's own box (ui-regions.ts): its light colours carry no more weight
 * than its dark ones, so a user style on the region's selector wins.
 */
const REGION_BOX =
	/(^|\s)(\.project-sidebar|\.workspace-inspector|\.session-composer|\[data-slot="(sidebar|right-panel)"\])$/;

function scoped(selector: string) {
	const s = selector.trim().replace(/\s+/g, " ");
	const page = /^:where\(html(?=[[)])/.exec(s);
	if (page) return `:where(html${SCOPE}${s.slice(page[0].length)}`;
	if (REGION_BOX.test(s) && !/^(html|:root|\.dark)(?![\w-])/.test(s))
		return `:where(html${SCOPE}) ${s}`;
	const root = /^(html|:root|\.dark)(?![\w-])/.exec(s);
	if (root) return `${root[1]}${SCOPE}${s.slice(root[1].length)}`;
	return `html${SCOPE} ${s}`;
}

function emit(nodes: readonly Node[]): string[] {
	const out: string[] = [];
	for (const node of nodes) {
		if (node.kind === "group") {
			const inner = emit(node.children);
			if (!inner.length) continue;
			if (/^@layer/i.test(node.prelude)) out.push(...inner);
			else out.push(`${node.prelude} {\n${inner.join("\n")}\n}`);
			continue;
		}
		const changed = splitTop(node.body, ";").flatMap((declaration) => {
			const colon = declaration.indexOf(":");
			if (colon === -1) return [];
			const property = declaration.slice(0, colon).trim();
			let value = declaration.slice(colon + 1).trim();
			const important = /!important\s*$/i.test(value);
			value = value.replace(/\s*!important\s*$/i, "");
			const next = lightDeclarationValue(property, value);
			return next === null
				? []
				: [
						`${property}: ${next.replace(/\s+/g, " ")}${important ? " !important" : ""};`,
					];
		});
		if (!changed.length || ALREADY_LIGHT.test(node.selector)) continue;
		const selectors = splitTop(node.selector, ",").map(scoped).join(", ");
		out.push(`${selectors} { ${changed.join(" ")} }`);
	}
	return out;
}

/** The light overrides for a stylesheet's text. */
export function lightSchemeSheet(css: string): string {
	return emit(parse(css.replace(/\/\*[\s\S]*?\*\//g, ""))).join("\n");
}

/**
 * Written by hand after the generated rules: what has no dark rule to turn
 * around (the browser's own controls, code and terminal colours). The
 * colour defaults have no weight, so a theme's own `:root` values win.
 */
export const LIGHT_SCHEME_BASE = `html${SCOPE} {
	/* The page sets a dark scheme inline; the light look wins over it. */
	color-scheme: light !important;
}
/* Defaults with no weight (:where), so a theme's own :root values win. */
:where(html${SCOPE}) {
	--app-code-text: #1f2328;
	--app-code-comment: #6e7781;
	--app-code-keyword: #cf222e;
	--app-code-string: #0a3069;
	--app-code-number: #0550ae;
	--app-code-function: #8250df;
	--app-code-type: #953800;
	--app-code-variable: #24292f;
	--app-code-bg: #f6f8fa;
	--app-terminal-bg: #fbfbfa;
	--app-terminal-text: #1f2328;
	--app-ansi-0: #24292f;
	--app-ansi-1: #cf222e;
	--app-ansi-2: #116329;
	--app-ansi-3: #7d4e00;
	--app-ansi-4: #0969da;
	--app-ansi-5: #8250df;
	--app-ansi-6: #1b7c83;
	--app-ansi-7: #6e7781;
	--app-ansi-8: #57606a;
	--app-ansi-9: #a40e26;
	--app-ansi-10: #1a7f37;
	--app-ansi-11: #633c01;
	--app-ansi-12: #218bff;
	--app-ansi-13: #a475f9;
	--app-ansi-14: #3192aa;
	--app-ansi-15: #8c959f;
}`;
