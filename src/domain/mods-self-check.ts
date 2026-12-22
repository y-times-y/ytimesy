/**
 * The Customize chat's visual self-check, as the page, the desktop app's
 * main process and the local runner share it (features/mods/self-check.ts
 * runs the checks; packages/desktop/src/mods/self-check-guard.ts decides).
 */

import type { PixelChecks } from "./self-check-pixels";

export type SelfCheckKind =
	| "visible"
	| "control"
	| "contrast"
	| "clipped"
	| "overlap"
	| "glyphs"
	| "errors"
	| "narrow";

export type SelfCheckProblem = {
	readonly kind: SelfCheckKind;
	/** Stable across runs on the same page: the before/after comparison matches on it. */
	readonly key: string;
	/** One plain line for the agent (and the person, when the change goes back). */
	readonly detail: string;
};

export type SelfCheckResult = {
	readonly ok: boolean;
	readonly problems: readonly SelfCheckProblem[];
	/** Text over a picture or scene: judged by the app on the window's real pixels (self-check-pixels.ts). */
	readonly pixels?: PixelChecks;
	/** What was looked at, so a pass is not empty. */
	readonly looked: { readonly controls: number; readonly texts: number };
};

/** The standard screens `look` can show. */
export const LOOK_SCREENS = [
	"chat",
	"sidebar",
	"right-panel",
	"settings",
	"narrow",
] as const;
export type LookScreen = (typeof LOOK_SCREENS)[number];

/** Window width for the narrow checks and the narrow screen (the window's minimum is 480). */
export const NARROW_WIDTH = 560;

/** The end of a Customize turn that changed something, for the person. */
export type CustomizeReview = {
	readonly turnId: string;
	/** kept: the change stays (Undo takes it away); reverted: the page was broken and it went back by itself. */
	readonly outcome: "kept" | "reverted";
	/** JPEG, base64: the window before the turn, and after it (when it went back: the change that was caught). */
	readonly before: string | null;
	readonly after: string | null;
	/** Full-access plugins the turn changed: they draw nothing, so the card names them. Absent in older apps. */
	readonly plugins?: readonly {
		readonly name: string;
		readonly change: "added" | "updated" | "removed";
	}[];
	/** Why it went back (the self-check's findings). */
	readonly problems: readonly string[];
};

/** Findings that mean the page itself is broken: the only ones that put the last good version back. */
export const HARD_BREAKAGE: readonly SelfCheckKind[] = [
	"errors",
	"visible",
	"control",
];

/** The page's self-check entry, set on `window` by the desktop app's page (self-check-host.ts). */
export const SELF_CHECK_GLOBAL = "__ytimesySelfCheck";

/** The tool the Customize chat's agent calls to see its work. */
export const LOOK_TOOL = {
	name: "look",
	description:
		"See the ytimesy app on this computer as the person sees it: pictures of standard screens with and without your pending change, plus the self-check's findings as information. Optional.",
	inputSchema: {
		type: "object",
		properties: {
			screens: {
				type: "array",
				items: { type: "string", enum: [...LOOK_SCREENS] },
				description:
					"Which screens to show (default: the ones your change is on). chat: the open chat as the person has it (a closed sidebar or panel stays closed); sidebar: the chat with the sidebar open; right-panel: the chat with the panel open; settings; narrow: a narrow window.",
			},
		},
		additionalProperties: false,
	},
} as const;

/** The tool the Customize chat's agent calls to ask the app what is on its page. */
export const INSPECT_TOOL = {
	name: "inspect",
	description:
		"Ask the running ytimesy app what is on its page. With a point {x, y} (window pixels): every element there from top to bottom, with tag, id, classes, data attributes, role, box, computed background colour and image, opacity, z-index, position, the app token behind the colour, and which layers are opaque (they hide anything drawn behind them). With a selector: the matches and their computed styles. With neither (or map: true): the app map, the regions with their selectors, boxes and tokens. screen opens a standard screen first (chat, sidebar, right-panel, settings, narrow).",
	inputSchema: {
		type: "object",
		properties: {
			point: {
				type: "object",
				properties: { x: { type: "number" }, y: { type: "number" } },
				required: ["x", "y"],
				additionalProperties: false,
			},
			selector: { type: "string", description: "A CSS selector." },
			map: { type: "boolean", description: "List the app's regions." },
			screen: { type: "string", enum: [...LOOK_SCREENS] },
		},
		additionalProperties: false,
	},
} as const;

export type InspectInput = {
	readonly point?: { readonly x: number; readonly y: number };
	readonly selector?: string;
	readonly map?: boolean;
	readonly screen?: LookScreen;
};

/** One element as the page reports it (serialisable; formatted by inspectText). */
export type InspectedElement = {
	readonly tag: string;
	readonly id: string;
	readonly classes: readonly string[];
	/** data-* attributes, name to value. */
	readonly data: Readonly<Record<string, string>>;
	readonly role: string;
	readonly box: {
		readonly x: number;
		readonly y: number;
		readonly w: number;
		readonly h: number;
	};
	readonly backgroundColor: string;
	readonly backgroundImage: string;
	/** The text colour. */
	readonly color: string;
	readonly opacity: string;
	readonly zIndex: string;
	readonly position: string;
	/** The app token or CSS variable the element's colour comes from, when it can be told. */
	readonly token: string;
	/** Its own background hides what is drawn behind it (alpha 0.95 or more, or a gradient/image). */
	readonly opaque: boolean;
	/** Why it counts as opaque, or the alpha it has. */
	readonly paint: string;
};

export type InspectReport = {
	readonly kind: "point" | "selector" | "map";
	readonly elements: readonly InspectedElement[];
	/** Map mode: a region's name, selector and the tokens that colour it. */
	readonly regions?: readonly {
		readonly name: string;
		readonly selector: string;
		readonly tokens: readonly string[];
		readonly element: InspectedElement | null;
	}[];
	readonly query: string;
	/** A background scene (a "background" mod) is running. */
	readonly scene: boolean;
	readonly note?: string;
};

function selectorOf(element: InspectedElement) {
	const data = Object.entries(element.data)
		.slice(0, 4)
		.map(([name, value]) => `[data-${name}${value ? `="${value}"` : ""}]`)
		.join("");
	return `${element.tag}${element.id ? `#${element.id}` : ""}${element.classes
		.slice(0, 4)
		.map((name) => `.${name}`)
		.join("")}${data}`;
}

function elementLine(element: InspectedElement, index?: number) {
	const { box } = element;
	return [
		`${index === undefined ? "-" : `${index + 1}.`} ${selectorOf(element)}${element.role ? ` role=${element.role}` : ""}`,
		`   box ${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.w)}x${Math.round(box.h)}; ${element.position}${element.zIndex !== "auto" ? `, z-index ${element.zIndex}` : ""}${element.opacity !== "1" ? `, opacity ${element.opacity}` : ""}`,
		`   background-color ${element.backgroundColor}${element.token ? ` (${element.token})` : ""}; background-image ${element.backgroundImage}; text ${element.color}`,
		`   ${element.opaque ? `OPAQUE LAYER: ${element.paint}` : `paints ${element.paint}`}`,
	].join("\n");
}

/** The agent's view of an inspect result. */
export function inspectText(report: InspectReport) {
	const scene = report.scene
		? "A background scene mod is running: it is drawn behind every layer below and shows only where all layers over it are see-through."
		: "No background scene mod is running.";
	if (report.kind === "map")
		return [
			`App map (${scene})`,
			...(report.regions ?? []).map(
				(region) =>
					`${region.name}: ${region.selector}${region.tokens.length ? `; tokens ${region.tokens.join(", ")}` : ""}${region.element ? `\n${elementLine(region.element)}` : " (not on screen now)"}`,
			),
			report.note ?? "",
		]
			.filter(Boolean)
			.join("\n");
	if (report.kind === "selector")
		return [
			`${report.elements.length} match${report.elements.length === 1 ? "" : "es"} for ${report.query}`,
			...report.elements.map((element, index) => elementLine(element, index)),
			report.note ?? "",
		]
			.filter(Boolean)
			.join("\n");
	const opaque = report.elements.filter((element) => element.opaque);
	const hiding = report.elements.findIndex((element) => element.opaque);
	return [
		`Elements at ${report.query}, top to bottom. ${scene}`,
		...report.elements.map((element, index) => elementLine(element, index)),
		opaque.length
			? `Opaque layers here: ${opaque.map(selectorOf).join(" | ")}. The topmost is ${hiding + 1}.: everything under it, a scene included, is hidden here.`
			: "No opaque layer at this point.",
		report.note ?? "",
	]
		.filter(Boolean)
		.join("\n");
}
