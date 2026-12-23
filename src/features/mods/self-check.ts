/**
 * The Customize chat's visual self-check: run in the real page, against the
 * change as it is applied, so the agent cannot leave the person with a UI
 * they cannot read or use. Every check is synchronous DOM and canvas work.
 *
 * A change is judged against the version before it (`checkChange`): the
 * page is measured with the last good styles, then with the pending ones,
 * in one task (nothing paints in between, so the person sees no flicker),
 * and only problems the change adds count. The app's own quirks never block
 * a change.
 */

import type {
	SelfCheckProblem,
	SelfCheckResult,
} from "#/domain/mods-self-check";
import type { PixelCheck } from "#/domain/self-check-pixels";

export type { SelfCheckProblem, SelfCheckResult };

/** The controls a person must always be able to see and press. Checked when the page has them. */
export const KEY_CONTROLS: readonly {
	readonly name: string;
	readonly selector: string;
}[] = [
	{ name: "the Send/Stop button", selector: ".session-send" },
	{ name: "the model picker", selector: "#session-harness-select" },
	{
		name: "the place toggle (This computer / Cloud)",
		selector: "[data-kind=where-it-runs]",
	},
	{
		name: "the sidebar toggle",
		selector: ".left-sidebar-toggle, .sidebar-brand-toggle",
	},
	{ name: "Settings", selector: "[data-slot=sidebar] button.sidebar-account" },
	{
		name: "the Customize box",
		selector: "[data-mods=customize] textarea",
	},
	{ name: "the safe mode switch", selector: "[data-mods=safe-mode]" },
];

/** Smallest size a control may shrink to, in CSS pixels. */
export const MIN_CONTROL_PX = 16;
/** WCAG AA: normal text 4.5:1, large text (24 px, or 18.66 px bold) 3:1. */
export const AA_NORMAL = 4.5;
export const AA_LARGE = 3;

const REGIONS = [
	"header",
	"composer",
	"sidebar",
	"messages",
	"right-panel",
	"settings",
] as const;
const MAX_TEXTS = 400;

type Rgba = readonly [number, number, number, number];

function round(value: number) {
	return Math.round(value * 100) / 100;
}

/** A short, stable name for an element: its region, tag and text. */
function describe(element: Element) {
	const region = element.closest("[data-slot]")?.getAttribute("data-slot");
	const label =
		element.getAttribute("aria-label") ??
		(element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
	return `${region ? `${region} ` : ""}${element.tagName.toLowerCase()}${label ? ` "${label}"` : ""}`;
}

export function colorReader(doc: Document) {
	const canvas = doc.createElement("canvas");
	canvas.width = canvas.height = 1;
	const context = canvas.getContext("2d", {
		willReadFrequently: true,
	}) as CanvasRenderingContext2D | null;
	return (color: string): Rgba => {
		if (!context) return [0, 0, 0, 0];
		context.clearRect(0, 0, 1, 1);
		context.fillStyle = "rgba(0,0,0,0)";
		context.fillStyle = color;
		context.fillRect(0, 0, 1, 1);
		const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data;
		return [r, g, b, a / 255];
	};
}

function over(top: Rgba, bottom: Rgba): Rgba {
	const a = top[3] + bottom[3] * (1 - top[3]);
	if (a === 0) return [0, 0, 0, 0];
	const mix = (i: 0 | 1 | 2) =>
		(top[i] * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / a;
	return [mix(0), mix(1), mix(2), a];
}

export function luminance([r, g, b]: readonly number[]) {
	const [R = 0, G = 0, B = 0] = [r, g, b].map((v) => {
		const c = (v ?? 0) / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * R + 0.7152 * G + 0.0722 * B;
}

export function contrastRatio(a: readonly number[], b: readonly number[]) {
	const [hi = 0, lo = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}

function isShown(win: Window, element: Element) {
	if (!element.isConnected) return false;
	const rects = element.getClientRects();
	if (!rects.length) return false;
	for (let node: Element | null = element; node; node = node.parentElement) {
		const style = win.getComputedStyle(node);
		if (style.display === "none" || style.visibility === "hidden") return false;
		if (Number(style.opacity) < 0.1) return false;
	}
	return true;
}

/** The part of the element's box no ancestor with overflow cuts away (and inside the window). */
function visibleBox(win: Window, element: Element) {
	const box = element.getBoundingClientRect();
	let left = Math.max(box.left, 0);
	let top = Math.max(box.top, 0);
	let right = Math.min(box.right, win.innerWidth);
	let bottom = Math.min(box.bottom, win.innerHeight);
	for (
		let node: Element | null = element.parentElement;
		node && node !== element.ownerDocument.documentElement;
		node = node.parentElement
	) {
		const style = win.getComputedStyle(node);
		if (style.overflowX !== "visible" || style.overflowY !== "visible") {
			const clip = node.getBoundingClientRect();
			if (style.overflowX !== "visible") {
				left = Math.max(left, clip.left);
				right = Math.min(right, clip.right);
			}
			if (style.overflowY !== "visible") {
				top = Math.max(top, clip.top);
				bottom = Math.min(bottom, clip.bottom);
			}
		}
	}
	return {
		left,
		top,
		right,
		bottom,
		width: Math.max(0, right - left),
		height: Math.max(0, bottom - top),
	};
}

/** A modal open over the page: controls outside it are covered on purpose. */
function openDialog(win: Window, doc: Document) {
	return (
		[
			...doc.querySelectorAll(
				"[role=dialog], [role=alertdialog], [data-slot=settings]",
			),
		].find((dialog) => isShown(win, dialog)) ?? null
	);
}

function checkControls(
	win: Window,
	doc: Document,
	problems: SelfCheckProblem[],
) {
	const dialog = openDialog(win, doc);
	let looked = 0;
	for (const control of KEY_CONTROLS) {
		const found = [...doc.querySelectorAll(control.selector)];
		if (!found.length) continue;
		// A control under an open dialog is covered by design; inside one it counts.
		const relevant = dialog
			? found.filter((element) => dialog.contains(element))
			: found;
		if (!relevant.length) continue;
		looked++;
		const problem = (why: string) =>
			problems.push({
				kind: "control",
				key: `control:${control.name}:${why}`,
				detail: `${control.name} ${why}.`,
			});
		const shown = relevant.filter((element) => isShown(win, element));
		if (!shown.length) {
			problem("is hidden");
			continue;
		}
		const element = shown[0] as Element;
		const box = visibleBox(win, element);
		if (box.width < MIN_CONTROL_PX || box.height < MIN_CONTROL_PX) {
			problem(
				`is cut down to ${Math.round(box.width)}x${Math.round(box.height)} px (at least ${MIN_CONTROL_PX}x${MIN_CONTROL_PX})`,
			);
			continue;
		}
		const x = box.left + box.width / 2;
		const y = box.top + box.height / 2;
		const hit = doc.elementFromPoint(x, y);
		if (!hit || !(element === hit || element.contains(hit))) {
			// A click goes where pointer-events lets it: none on the control means it cannot be pressed.
			problem(
				hit
					? `is covered by ${describe(hit)}`
					: "cannot be clicked (nothing takes the click)",
			);
			continue;
		}
		const style = win.getComputedStyle(element);
		if (style.pointerEvents === "none") problem("cannot be clicked");
		// A label squeezed to a letter or two ("C") is as bad as a hidden one.
		const label = element.textContent?.replace(/\s+/g, " ").trim() ?? "";
		if (label.length > 3) {
			const inner = element.getBoundingClientRect().width;
			const need = Math.min(textWidth(win, doc, element, label), 64);
			if (inner + 1 < need)
				problem(
					`is squeezed to ${Math.round(inner)} px; its label "${label.slice(0, 30)}" no longer reads`,
				);
		}
	}
	return looked;
}

let measureCanvas: HTMLCanvasElement | null = null;
function fontOf(win: Window, element: Element) {
	const style = win.getComputedStyle(element);
	return `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
}
function textWidth(win: Window, doc: Document, element: Element, text: string) {
	measureCanvas ??= doc.createElement("canvas");
	const context = measureCanvas.getContext("2d");
	if (!context) return 0;
	context.font = fontOf(win, element);
	return context.measureText(text).width;
}

/** Elements that hold text of their own (a direct, non-blank text node). */
function textElements(win: Window, doc: Document) {
	const roots = REGIONS.flatMap((region) => [
		...doc.querySelectorAll(`[data-slot="${region}"]`),
	]);
	const seen = new Set<Element>();
	const out: Element[] = [];
	for (const root of roots) {
		const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		for (
			let node = walker.nextNode();
			node && out.length < MAX_TEXTS;
			node = walker.nextNode()
		) {
			if (!node.textContent?.trim()) continue;
			const parent = node.parentElement;
			if (!parent || seen.has(parent)) continue;
			seen.add(parent);
			if (parent.closest("svg, iframe, script, style, [aria-hidden=true]"))
				continue;
			if (!isShown(win, parent)) continue;
			out.push(parent);
		}
	}
	return out;
}

/** Text over a picture or a scene: the CSS colours cannot say what is behind it, the window's pixels can. */
const MAX_PIXEL_CHECKS = 60;

function checkContrast(
	win: Window,
	elements: readonly Element[],
	problems: SelfCheckProblem[],
	pixels: PixelCheck[] = [],
) {
	const read = colorReader(win.document);
	const sceneOn = Boolean(win.document.documentElement.dataset.modBackground);
	/** An image, or only see-through layers down to the page over a running scene, sits behind the text. */
	const pictureBehind = (element: Element) => {
		for (let node: Element | null = element; node; node = node.parentElement) {
			const style = win.getComputedStyle(node);
			if (style.backgroundImage !== "none" && style.backgroundImage !== "")
				return true;
			if (read(style.backgroundColor)[3] >= 0.99)
				return sceneOn && (node.tagName === "HTML" || node.tagName === "BODY");
		}
		return sceneOn;
	};
	const backdrop = (element: Element): Rgba => {
		const layers: Rgba[] = [];
		for (let node: Element | null = element; node; node = node.parentElement) {
			const color = read(win.getComputedStyle(node).backgroundColor);
			if (color[3] > 0) layers.push(color);
			if (color[3] >= 0.99) break;
		}
		let base: Rgba = [255, 255, 255, 1];
		if (!layers.length || (layers.at(-1)?.[3] ?? 0) < 0.99) {
			const root = read(
				win.getComputedStyle(win.document.documentElement).backgroundColor,
			);
			if (root[3] > 0) base = over(root, base);
		}
		for (const layer of layers.reverse()) base = over(layer, base);
		return base;
	};
	for (const element of elements) {
		const style = win.getComputedStyle(element);
		// WCAG leaves disabled controls out.
		if ((element as HTMLButtonElement).disabled) continue;
		if (element.closest("[disabled], [aria-disabled=true]")) continue;
		// The "Working on it…" placeholder is an animation (a moving shimmer), not text anyone reads at rest.
		if (element.closest(".session-shimmer")) continue;
		if (pixels.length < MAX_PIXEL_CHECKS && pictureBehind(element)) {
			const box = element.getBoundingClientRect();
			const size = Number.parseFloat(style.fontSize);
			const bold = Number(style.fontWeight) >= 700;
			const color = read(style.color);
			pixels.push({
				key: `contrast:${describe(element)}`,
				label: describe(element),
				color: [color[0], color[1], color[2], color[3]],
				rect: { x: box.x, y: box.y, w: box.width, h: box.height },
				need: size >= 24 || (bold && size >= 18.66) ? AA_LARGE : AA_NORMAL,
			});
			continue;
		}
		const back = backdrop(element);
		const text = over(read(style.color), back);
		const ratio = contrastRatio(text, back);
		const size = Number.parseFloat(style.fontSize);
		const bold = Number(style.fontWeight) >= 700;
		const need = size >= 24 || (bold && size >= 18.66) ? AA_LARGE : AA_NORMAL;
		if (ratio + 0.005 < need)
			problems.push({
				kind: "contrast",
				key: `contrast:${describe(element)}`,
				detail: `${describe(element)} reads at ${round(ratio)}:1 (needs ${need}:1): ${style.color} on rgb(${back.slice(0, 3).map(Math.round).join(", ")}).`,
			});
	}
}

function checkClippedAndOverlap(
	win: Window,
	elements: readonly Element[],
	problems: SelfCheckProblem[],
) {
	const boxes: {
		element: Element;
		box: ReturnType<typeof visibleBox>;
	}[] = [];
	for (const element of elements) {
		const style = win.getComputedStyle(element);
		const html = element as HTMLElement;
		const hides =
			style.overflowX !== "visible" ||
			style.overflowY !== "visible" ||
			style.textOverflow === "ellipsis";
		// Truncation with an ellipsis or a line clamp is a deliberate, readable cut.
		const clamped =
			style.textOverflow === "ellipsis" ||
			(style.getPropertyValue("-webkit-line-clamp") || "none") !== "none";
		if (
			hides &&
			!clamped &&
			style.overflowX !== "auto" &&
			style.overflowX !== "scroll" &&
			style.overflowY !== "auto" &&
			style.overflowY !== "scroll"
		) {
			const lineHeight =
				Number.parseFloat(style.lineHeight) ||
				Number.parseFloat(style.fontSize) * 1.2;
			if (
				html.scrollWidth > html.clientWidth + 2 ||
				html.scrollHeight > html.clientHeight + Math.max(2, lineHeight / 2)
			)
				problems.push({
					kind: "clipped",
					key: `clipped:${describe(element)}`,
					detail: `${describe(element)} is cut off (its text is ${html.scrollWidth}x${html.scrollHeight} px in a ${html.clientWidth}x${html.clientHeight} px box).`,
				});
		}
		// Only what shows: a row scrolled out of its list is not over what lies past the list.
		const box = visibleBox(win, element);
		if (box.width > 0 && box.height > 0) boxes.push({ element, box });
	}
	// Two pieces of text drawn over each other (neither inside the other).
	for (let i = 0; i < boxes.length; i++) {
		const a = boxes[i] as (typeof boxes)[number];
		for (let j = i + 1; j < boxes.length; j++) {
			const b = boxes[j] as (typeof boxes)[number];
			if (a.element.contains(b.element) || b.element.contains(a.element))
				continue;
			const width =
				Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
			const height =
				Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
			if (width <= 0 || height <= 0) continue;
			const smaller = Math.min(
				a.box.width * a.box.height,
				b.box.width * b.box.height,
			);
			if ((width * height) / smaller < 0.3) continue;
			problems.push({
				kind: "overlap",
				key: `overlap:${describe(a.element)}|${describe(b.element)}`,
				detail: `${describe(a.element)} and ${describe(b.element)} are drawn over each other.`,
			});
		}
	}
}

/** Draws one character in a font and returns a fingerprint of its pixels ("" when nothing shows). */
function glyphPrint(context: CanvasRenderingContext2D, char: string) {
	const size = 40;
	context.clearRect(0, 0, size, size);
	context.fillText(char, 4, size - 10);
	const data = context.getImageData(0, 0, size, size).data;
	let print = 0;
	let ink = 0;
	for (let i = 3; i < data.length; i += 4) {
		const alpha = data[i] ?? 0;
		if (alpha > 96) {
			ink++;
			print = (print * 31 + i) | 0;
		}
	}
	return ink ? `${ink}:${print}` : "";
}

/**
 * Missing glyphs: in a font that cannot draw them, different letters come
 * out as the same box (or as nothing). Real letters never all look alike.
 */
function checkGlyphs(
	win: Window,
	doc: Document,
	elements: readonly Element[],
	problems: SelfCheckProblem[],
) {
	const byFont = new Map<string, { element: Element; chars: Set<string> }>();
	for (const element of elements) {
		const font = fontOf(win, element);
		const entry = byFont.get(font) ?? { element, chars: new Set<string>() };
		for (const node of element.childNodes) {
			if (node.nodeType !== 3) continue;
			for (const char of node.textContent ?? "") {
				if (/\s/.test(char)) continue;
				if (entry.chars.size >= 24) break;
				entry.chars.add(char);
			}
		}
		byFont.set(font, entry);
	}
	const canvas = doc.createElement("canvas");
	canvas.width = canvas.height = 40;
	const context = canvas.getContext("2d", { willReadFrequently: true });
	if (!context) return;
	for (const [font, { element, chars }] of byFont) {
		// Letters and digits only: punctuation may legitimately look alike.
		const letters = [...chars].filter((char) => /[\p{L}\p{N}]/u.test(char));
		if (letters.length < 3) continue;
		const style = win.getComputedStyle(element);
		context.font = `${style.fontStyle} ${style.fontWeight} 28px ${style.fontFamily}`;
		context.fillStyle = "#000";
		const prints = new Map<string, string[]>();
		for (const char of letters) {
			const print = glyphPrint(context, char);
			prints.set(print, [...(prints.get(print) ?? []), char]);
		}
		const blank = prints.get("") ?? [];
		const box = [...prints.entries()]
			.filter(([print, same]) => print && same.length >= 3)
			.flatMap(([, same]) => same);
		const missing = [...blank, ...box];
		if (missing.length >= 3)
			problems.push({
				kind: "glyphs",
				key: `glyphs:${style.fontFamily}`,
				detail: `The font ${style.fontFamily} cannot draw ${missing.slice(0, 8).join(" ")} (they show as ${blank.length >= box.length ? "nothing" : "the same box"}); first seen in ${describe(element)}.`,
			});
		void font;
	}
}

/** The app is on screen at all: its main parts take up space and can be hit. */
function checkVisible(
	win: Window,
	doc: Document,
	problems: SelfCheckProblem[],
) {
	const body = doc.body;
	const style = body ? win.getComputedStyle(body) : null;
	const hit = doc.elementFromPoint(win.innerWidth / 2, win.innerHeight / 2);
	const shownRegions = REGIONS.filter((region) => {
		const element = doc.querySelector(`[data-slot="${region}"]`);
		return element && isShown(win, element);
	});
	const anyRegion = REGIONS.some((region) =>
		doc.querySelector(`[data-slot="${region}"]`),
	);
	if (
		!body ||
		style?.display === "none" ||
		style?.visibility === "hidden" ||
		Number(style?.opacity ?? 1) < 0.1 ||
		!hit ||
		hit === doc.documentElement ||
		(anyRegion && shownRegions.length === 0)
	)
		problems.push({
			kind: "visible",
			key: "visible:app",
			detail:
				"The app is not on screen: its sidebar, chat and composer are all hidden.",
		});
}

const ERROR_SCREEN = "[data-route-error], [data-chat-recover]";

function checkErrorScreen(doc: Document, problems: SelfCheckProblem[]) {
	const screen = doc.querySelector(ERROR_SCREEN);
	if (screen || doc.body?.innerText.includes("Something went wrong"))
		problems.push({
			kind: "errors",
			key: "errors:screen",
			detail: "The app shows its error screen.",
		});
}

/** Every check of the page as it is now. */
export function inspectPage(win: Window): {
	problems: SelfCheckProblem[];
	looked: { controls: number; texts: number };
	pixels?: PixelCheck[];
} {
	const doc = win.document;
	const problems: SelfCheckProblem[] = [];
	checkVisible(win, doc, problems);
	const controls = checkControls(win, doc, problems);
	const texts = textElements(win, doc);
	const pixels: PixelCheck[] = [];
	checkContrast(win, texts, problems, pixels);
	checkClippedAndOverlap(win, texts, problems);
	checkGlyphs(win, doc, texts, problems);
	checkErrorScreen(doc, problems);
	return { problems, looked: { controls, texts: texts.length }, pixels };
}

/** The narrow-window checks: the controls still work and nothing spills sideways. */
export function inspectNarrow(win: Window) {
	const doc = win.document;
	const problems: SelfCheckProblem[] = [];
	checkVisible(win, doc, problems);
	const controls = checkControls(win, doc, problems);
	// The widest of the page's own boxes: the window, the body, or the app's frame.
	const widest = Math.max(
		doc.documentElement.scrollWidth,
		doc.body?.scrollWidth ?? 0,
		...[...(doc.body?.children ?? [])].map((child) => child.scrollWidth),
	);
	const spill = widest - win.innerWidth;
	if (spill > 2)
		problems.push({
			kind: "narrow",
			key: "spill",
			detail: `the page spills ${spill} px sideways.`,
		});
	return {
		problems: problems.map(
			(problem): SelfCheckProblem => ({
				...problem,
				kind: "narrow",
				key: `narrow:${problem.key}`,
				detail: `At ${win.innerWidth} px wide: ${problem.detail}`,
			}),
		),
		looked: { controls, texts: 0 },
	};
}

/** Problems in `after` that `before` did not have (matched on their keys). */
export function newProblems(
	before: readonly SelfCheckProblem[],
	after: readonly SelfCheckProblem[],
) {
	const known = new Set(before.map((problem) => problem.key));
	return after.filter((problem) => !known.has(problem.key));
}

/**
 * The change judged against the version before it: `apply(css)` puts a
 * sheet on the page (synchronously); measured with `beforeCss`, then with
 * `afterCss`, which stays applied.
 */
export function checkChange(
	win: Window,
	input: {
		readonly apply: (css: string) => void;
		readonly beforeCss: string;
		readonly afterCss: string;
		readonly inspect?: (win: Window) => ReturnType<typeof inspectPage>;
		readonly pageErrors?: readonly string[];
	},
): SelfCheckResult {
	const inspect = input.inspect ?? inspectPage;
	// The change first, as it is on screen (its fonts loaded), then the version
	// before it; the change is put back at the end.
	input.apply(input.afterCss);
	const after = inspect(win);
	input.apply(input.beforeCss);
	const before = inspect(win);
	input.apply(input.afterCss);
	const problems: SelfCheckProblem[] = [
		...newProblems(before.problems, after.problems),
		...(input.pageErrors ?? []).slice(0, 3).map(
			(error, index): SelfCheckProblem => ({
				kind: "errors",
				key: `errors:page:${index}`,
				detail: `The page threw: ${error.slice(0, 200)}`,
			}),
		),
	];
	// Errors on the page fail any change, even when the version before had them too.
	if (after.problems.some((problem) => problem.key === "errors:screen"))
		if (!problems.some((problem) => problem.key === "errors:screen"))
			problems.push(
				after.problems.find(
					(problem) => problem.key === "errors:screen",
				) as SelfCheckProblem,
			);
	return {
		ok: problems.length === 0,
		problems,
		looked: after.looked,
		...(after.pixels?.length
			? {
					pixels: {
						viewport: { width: win.innerWidth, height: win.innerHeight },
						items: after.pixels,
					},
				}
			: {}),
	};
}
