import { DRAWING_SECTION } from "#/domain/mods-drawing";
import type {
	InspectedElement,
	InspectInput,
	InspectReport,
} from "#/domain/mods-self-check";
import { GROUP_BY_PROJECT_CSS } from "#/domain/ui-regions";
import { colorReader } from "./self-check";

/**
 * The `inspect` tool's page side: what is on the page at a point, for a
 * selector, or as a map of the app's regions. Read-only; the answer is plain
 * data (formatted by inspectText in domain/mods-self-check.ts).
 */

/** Colour tokens a computed background may come from, checked by value. */
const COLOR_TOKENS = [
	"--app-sidebar-bg",
	"--app-panel-bg",
	"--app-composer-bg",
	"--app-bg",
	"--app-surface",
	"--app-canvas",
	"--app-derived-sidebar",
	"--app-derived-bg",
	"--app-derived-surface",
	"--app-derived-composer",
	"--list-hover-bg",
	"--list-selected-bg",
	"--menu-bg",
	"--background",
	"--sidebar",
	"--card",
	"--muted",
];
const TEXT_TOKENS = [
	"--app-text",
	"--app-text-muted",
	"--app-accent",
	"--list-text-strong",
	"--list-text-secondary",
	"--list-heading-color",
	"--list-icon-color",
	"--app-ink",
];

/** An element is opaque when its own background hides what is behind it. */
export const OPAQUE_ALPHA = 0.95;

const MAP: readonly {
	name: string;
	selector: string;
	tokens: readonly string[];
}[] = [
	{ name: "page root", selector: "html", tokens: ["--app-bg", "--app-text"] },
	{ name: "chat page", selector: ".workspace-main", tokens: ["--app-bg"] },
	{
		name: "sidebar",
		selector: '[data-slot="sidebar"]',
		tokens: ["--app-sidebar-bg", "--app-derived-sidebar"],
	},
	{
		name: "sidebar nav items",
		selector: ".sidebar-nav-item",
		tokens: [
			"--list-text-secondary",
			"--list-text-strong",
			"--list-hover-bg",
			"--list-selected-bg",
			"--list-icon-color",
		],
	},
	{
		name: "Super agent rows",
		selector: '[data-slot="super-agent-row"]',
		tokens: ["--project-order", "--list-text-strong"],
	},
	{
		name: "thread rows",
		selector: '[data-slot="thread-row"], .sidebar-chat',
		tokens: ["--list-text-strong", "--list-text-muted", "--list-selected-bg"],
	},
	{
		name: "header",
		selector: '[data-slot="header"]',
		tokens: ["--app-text", "--app-text-muted"],
	},
	{
		name: "messages",
		selector: '[data-slot="messages"]',
		tokens: ["--app-text", "--app-surface"],
	},
	{
		name: "composer",
		selector: '[data-slot="composer"] .session-composer',
		tokens: ["--app-composer-bg"],
	},
	{
		name: "right panel",
		selector: '[data-slot="right-panel"]',
		tokens: ["--app-panel-bg"],
	},
	{
		name: "right panel tabs",
		selector: '[data-slot="right-panel-tab"]',
		tokens: ["--app-text", "--list-selected-bg"],
	},
	{
		name: "settings",
		selector: '[data-slot="settings"]',
		tokens: ["--app-bg", "--app-surface"],
	},
];

function rgbaText(color: readonly number[]) {
	const [r = 0, g = 0, b = 0, a = 1] = color;
	return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${Math.round(a * 100) / 100})`;
}

export function inspectOne(win: Window, element: Element): InspectedElement {
	const doc = win.document;
	const read = colorReader(doc);
	const style = win.getComputedStyle(element);
	const root = win.getComputedStyle(doc.documentElement);
	const here = (name: string) => style.getPropertyValue(name).trim();
	const background = read(style.backgroundColor);
	const image = style.backgroundImage;
	const hasImage = image !== "none" && image !== "";
	const same = (a: readonly number[], b: readonly number[]) =>
		Math.abs((a[0] ?? 0) - (b[0] ?? 0)) < 2 &&
		Math.abs((a[1] ?? 0) - (b[1] ?? 0)) < 2 &&
		Math.abs((a[2] ?? 0) - (b[2] ?? 0)) < 2 &&
		Math.abs((a[3] ?? 0) - (b[3] ?? 0)) < 0.02;
	const tokenFor = (value: readonly number[], names: readonly string[]) => {
		for (const name of names) {
			const raw = here(name) || root.getPropertyValue(name).trim();
			if (raw && same(read(raw), value)) return name;
		}
		return "";
	};
	const textToken = tokenFor(read(style.color), TEXT_TOKENS);
	const token =
		(background[3] > 0 ? tokenFor(background, COLOR_TOKENS) : "") ||
		(textToken ? `text colour is ${textToken}` : "");
	const opaque =
		(background[3] >= OPAQUE_ALPHA || hasImage) &&
		Number(style.opacity) >= OPAQUE_ALPHA;
	const paint = hasImage
		? `background-image ${image.slice(0, 80)}${background[3] > 0 ? ` over ${rgbaText(background)}` : ""}`
		: background[3] === 0
			? "nothing (see-through)"
			: `${rgbaText(background)}${opaque ? "" : " (see-through in part)"}`;
	const box = element.getBoundingClientRect();
	const data: Record<string, string> = {};
	for (const attribute of element.attributes)
		if (attribute.name.startsWith("data-") && Object.keys(data).length < 6)
			data[attribute.name.slice(5)] = attribute.value.slice(0, 40);
	return {
		tag: element.tagName.toLowerCase(),
		id: element.id,
		classes: [...element.classList].slice(0, 6),
		data,
		role: element.getAttribute("role") ?? "",
		box: { x: box.x, y: box.y, w: box.width, h: box.height },
		backgroundColor: rgbaText(background),
		backgroundImage: hasImage ? image.slice(0, 80) : "none",
		color: style.color,
		opacity: style.opacity,
		zIndex: style.zIndex,
		position: style.position,
		token,
		opaque,
		paint,
	};
}

/**
 * Said with any answer about the sidebar's rows. It ships with the page, so
 * an installed app whose guide is older hears it too.
 */
const ROWS_NOTE = `Every Super agent row and thread row carries data-project-id and --project-order (1, 2, 3, ...: one number for each project), so one style in styles/ can group the app's own rows by project, for any number of projects. This check window may list fewer projects than the person has (not those on this computer); the style covers them all:\n${GROUP_BY_PROJECT_CSS}`;
const ROWS = '[data-slot="super-agent-row"], [data-slot="thread-row"]';

export function inspectPage(win: Window, input: InspectInput): InspectReport {
	const doc = win.document;
	const scene = Boolean(doc.documentElement.dataset.modBackground);
	if (input.point) {
		const { x, y } = input.point;
		const stack = doc.elementsFromPoint(x, y).slice(0, 14);
		return {
			kind: "point",
			query: `(${Math.round(x)}, ${Math.round(y)}) in a ${win.innerWidth}x${win.innerHeight} window`,
			scene,
			elements: stack.map((element) => inspectOne(win, element)),
			...(stack.length
				? {}
				: { note: "Nothing there: the point is outside the window." }),
		};
	}
	if (input.selector) {
		let found: Element[] = [];
		const notes: string[] = [];
		try {
			found = [...doc.querySelectorAll(input.selector)];
		} catch {
			notes.push("That is not a valid CSS selector.");
		}
		if (found.length > 8) notes.push(`${found.length - 8} more not shown.`);
		if (
			doc.documentElement.dataset.sidebar === "closed" &&
			found.some((element) => element.closest('[data-slot="sidebar"]'))
		)
			notes.push(
				'The sidebar is closed now, so this is not on screen; screen: "sidebar" opens it.',
			);
		if (
			found.some(
				(element) =>
					element.closest('[data-slot="sidebar"]') &&
					(element.closest(ROWS) || element.querySelector(ROWS)),
			)
		)
			notes.push(ROWS_NOTE);
		return {
			kind: "selector",
			query: input.selector,
			scene,
			elements: found.slice(0, 8).map((element) => inspectOne(win, element)),
			...(notes.length ? { note: notes.join(" ") } : {}),
		};
	}
	const dataset = doc.documentElement.dataset;
	return {
		kind: "map",
		query: "app map",
		scene,
		elements: [],
		regions: MAP.map((region) => {
			const element = doc.querySelector(region.selector);
			return {
				name: region.name,
				selector: region.selector,
				tokens: region.tokens,
				element: element?.getClientRects().length
					? inspectOne(win, element)
					: null,
			};
		}),
		note: `Page attributes: data-customization=${dataset.customization ?? "off"}, data-app-scheme=${dataset.appScheme ?? "dark"}, data-agent-turn=${dataset.agentTurn ?? "idle"}. Row text colours (--list-text-secondary and the other --list-* tokens) derive from --app-ink and --app-canvas; set them on [data-slot="sidebar"] to change the sidebar only. ${ROWS_NOTE}\n\n${DRAWING_SECTION}`,
	};
}
