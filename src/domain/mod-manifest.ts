import { MOD_DATA_LIMITS } from "./mod-data";
import { type PartSlot, parsePartSlot } from "./mod-parts";

/**
 * A mod's manifest (`mod.json` at the top of its folder): what it is, which
 * version of the mod API it was written for, what it may do (capabilities)
 * and where it shows up (slots). Everything a mod can reach is named here,
 * so the app can show it before install and refuse anything else at run time.
 *
 * Two kinds share the format:
 * - "mod": web code shown in sandboxed frames, talking to the app only
 *   through the capabilities it declares (mod-bridge.ts). Runs on the web and
 *   in the desktop app.
 * - "plugin": Node code the desktop app runs in its own process, with full
 *   access to this computer. Desktop only, off until the person allows it.
 */

import {
	isSurfaceSlotType,
	parseSurfaceSlot,
	SURFACE_LOGIC_SLOT_TYPES,
	SURFACE_SLOT_TYPES,
	SURFACE_SLOTS_API,
	type SurfaceSlot,
} from "./mod-surface-slots";

/**
 * The mod API this app speaks. A mod written for a newer one is refused.
 * 2 added the surfaces in mod-surface-slots.ts, part slots (mod-parts.ts) and
 * the threads.read and files.read capabilities, and lets a theme set `scheme`
 * ("light" gives the app its built-in light look); an API 1 mod loads as before.
 */
export const MOD_API_VERSION = 2;
/** The oldest mod API this app still loads. */
export const MOD_API_OLDEST = 1;

export const MOD_SLOT_TYPES = [
	"panel.tab",
	"sidebar.section",
	"composer.action",
	"composer.command",
	"message.action",
	"status.item",
	"theme",
	...SURFACE_SLOT_TYPES,
	"background",
	"part",
] as const;
export type ModSlotType = (typeof MOD_SLOT_TYPES)[number];

export const MOD_CAPABILITIES = [
	"chat.read",
	"composer.insert",
	"chat.send",
	"storage",
	"net",
	"threads.read",
	"files.read",
	"data.read",
] as const;
export type ModCapability = (typeof MOD_CAPABILITIES)[number];

export const MOD_EVENTS = [
	"turn.started",
	"turn.finished",
	"message.sent",
] as const;
export type ModEvent = (typeof MOD_EVENTS)[number];

/** What each capability lets a mod do, in the words shown before install. */
export const MOD_CAPABILITY_LABELS: Record<ModCapability, string> = {
	"chat.read": "Read the open chat",
	"composer.insert": "Put text in your message box",
	"chat.send": "Send messages, after you confirm each one",
	storage: "Keep its own settings",
	net: "Reach the listed sites, after you allow it once",
	"threads.read": "See your thread list and open threads",
	"files.read": "See the files and changes it shows, and open files",
	"data.read": "Show live data from the full-access plugins it lists",
};

/** Slots that show the mod's own page in a frame. */
export const PAGE_SLOT_TYPES = [
	"panel.tab",
	"sidebar.section",
	"background",
] as const;

/**
 * Icons a button slot may name (`"icon": "sparkles"`): drawn by the app from
 * its own set, so a mod never ships markup into the app's page.
 */
export const MOD_ICONS = [
	"blocks",
	"sparkles",
	"wand",
	"list-checks",
	"file-text",
	"clipboard",
	"timer",
	"gauge",
	"activity",
	"chart",
	"bug",
	"git-pull-request",
	"rocket",
	"camera",
	"music",
	"palette",
	"star",
	"zap",
	"message",
	"terminal",
] as const;
export type ModIcon = (typeof MOD_ICONS)[number];
/** Slots whose clicks or text run the mod's logic file (`main`). */
const LOGIC_SLOT_TYPES = [
	"composer.action",
	"composer.command",
	"message.action",
	"status.item",
] as const;

export type PageSlot = {
	readonly type: (typeof PAGE_SLOT_TYPES)[number];
	readonly id: string;
	readonly title: string;
	readonly entry: string;
};
export type ActionSlot = {
	readonly type: "composer.action" | "message.action" | "status.item";
	readonly id: string;
	readonly title: string;
	/** A button's icon from MOD_ICONS; the app's generic one when left out. */
	readonly icon?: ModIcon;
};
export type CommandSlot = {
	readonly type: "composer.command";
	readonly id: string;
	readonly title: string;
	/** Typed after a slash: `/standup`. */
	readonly name: string;
};
export type ThemeSlot = {
	readonly type: "theme";
	readonly id: string;
	readonly title: string;
	/** A CSS file of the mod, added to the app's page. */
	readonly entry: string;
	/** "light": the app switches to its built-in light look under this theme (API 2). */
	readonly scheme?: ThemeScheme;
};
export const THEME_SCHEMES = ["light", "dark"] as const;
export type ThemeScheme = (typeof THEME_SCHEMES)[number];
export type ModSlot =
	| PageSlot
	| ActionSlot
	| CommandSlot
	| ThemeSlot
	| SurfaceSlot
	| PartSlot;

type ManifestBase = {
	readonly id: string;
	readonly name: string;
	readonly version: string;
	readonly api: number;
	readonly description: string;
};
export type WebModManifest = ManifestBase & {
	readonly kind: "mod";
	readonly capabilities: readonly ModCapability[];
	/** Host names `net` may reach (exact names, lower case). */
	readonly net: readonly string[];
	/** Plugin ids `data.read` may read live data from and call (mod-data.ts). */
	readonly data: readonly string[];
	/** The mod's logic file, run in a hidden sandboxed frame. */
	readonly main: string | null;
	readonly slots: readonly ModSlot[];
	readonly events: readonly ModEvent[];
};
export type PluginManifest = ManifestBase & {
	readonly kind: "plugin";
	/** The Node file the desktop app runs in the plugin's own process. */
	readonly node: string;
};
export type ModManifest = WebModManifest | PluginManifest;

export type ParsedManifest =
	| { readonly ok: true; readonly manifest: ModManifest }
	| { readonly ok: false; readonly problems: readonly string[] };

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const VERSION = /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/;
const COMMAND = /^[a-z][a-z0-9-]{0,23}$/;
const HOST =
	/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;
const MAX_SLOTS = 12;
const MAX_HOSTS = 10;

export function modApiCompatible(api: number): boolean {
	return (
		Number.isInteger(api) && api >= MOD_API_OLDEST && api <= MOD_API_VERSION
	);
}

/** A relative file path that stays inside the mod's folder. */
export function isModFilePath(value: unknown): value is string {
	if (typeof value !== "string" || !value || value.length > 120) return false;
	if (value.startsWith("/") || value.includes("\\")) return false;
	return value
		.split("/")
		.every((part) => part !== "" && part !== "." && part !== "..");
}

const text = (value: unknown, max: number) =>
	typeof value === "string" && value.trim() && value.length <= max
		? value.trim()
		: null;

function parseSlot(
	raw: unknown,
	index: number,
	problems: string[],
	context: { readonly api: number; readonly capabilities: readonly string[] },
): ModSlot | null {
	const slot = (raw && typeof raw === "object" ? raw : {}) as Record<
		string,
		unknown
	>;
	const where = `slot ${index + 1}`;
	const type = slot.type;
	if (!MOD_SLOT_TYPES.includes(type as ModSlotType)) {
		problems.push(`${where}: unknown type ${JSON.stringify(type)}`);
		return null;
	}
	const id = typeof slot.id === "string" && ID.test(slot.id) ? slot.id : null;
	const title = text(slot.title, 40);
	if (!id)
		problems.push(`${where}: id must be lower case letters, digits and dashes`);
	if (!title)
		problems.push(`${where}: title is required (40 characters at most)`);
	if (!id || !title) return null;
	if (isSurfaceSlotType(type)) {
		if (context.api < SURFACE_SLOTS_API) {
			problems.push(`${where}: ${type} needs "api": ${SURFACE_SLOTS_API}`);
			return null;
		}
		return parseSurfaceSlot(
			slot,
			{ type, id, title },
			where,
			problems,
			isModFilePath,
		);
	}
	if (type === "part") {
		if (!isModFilePath(slot.entry)) {
			problems.push(`${where}: entry must be a file inside the mod`);
			return null;
		}
		return parsePartSlot(
			slot,
			{ id, title, entry: slot.entry },
			{ where, ...context },
			problems,
		);
	}
	if (
		type === "panel.tab" ||
		type === "sidebar.section" ||
		type === "background" ||
		type === "theme"
	) {
		if (!isModFilePath(slot.entry)) {
			problems.push(`${where}: entry must be a file inside the mod`);
			return null;
		}
		if (type === "theme" && slot.scheme !== undefined) {
			if (!THEME_SCHEMES.includes(slot.scheme as ThemeScheme)) {
				problems.push(`${where}: scheme must be "light" or "dark"`);
				return null;
			}
			if (context.api < 2) {
				problems.push(`${where}: scheme needs "api": 2`);
				return null;
			}
			return {
				type,
				id,
				title,
				entry: slot.entry,
				scheme: slot.scheme as ThemeScheme,
			};
		}
		return { type, id, title, entry: slot.entry } as PageSlot | ThemeSlot;
	}
	if (type === "composer.command") {
		if (typeof slot.name !== "string" || !COMMAND.test(slot.name)) {
			problems.push(
				`${where}: name must be one word in lower case, like "standup"`,
			);
			return null;
		}
		return { type, id, title, name: slot.name };
	}
	if (slot.icon !== undefined && !MOD_ICONS.includes(slot.icon as ModIcon)) {
		problems.push(
			`${where}: icon must be one of ${MOD_ICONS.map((icon) => `"${icon}"`).join(", ")}`,
		);
		return null;
	}
	return {
		type: type as ActionSlot["type"],
		id,
		title,
		...(slot.icon !== undefined ? { icon: slot.icon as ModIcon } : {}),
	};
}

/** Reads a manifest; never throws. Problems are short lines an agent or a person can act on. */
export function parseModManifest(raw: unknown): ParsedManifest {
	if (!raw || typeof raw !== "object" || Array.isArray(raw))
		return { ok: false, problems: ["mod.json must hold one JSON object"] };
	const input = raw as Record<string, unknown>;
	const problems: string[] = [];
	if (typeof input.api !== "number" || input.api > MOD_API_VERSION)
		return {
			ok: false,
			problems: [
				`api ${JSON.stringify(input.api)} is newer than this app understands (it speaks ${MOD_API_VERSION})`,
			],
		};
	if (!modApiCompatible(input.api))
		problems.push(`api ${input.api} is no longer supported`);
	const id =
		typeof input.id === "string" && ID.test(input.id) ? input.id : null;
	if (!id) problems.push("id must be lower case letters, digits and dashes");
	const name = text(input.name, 40);
	if (!name) problems.push("name is required (40 characters at most)");
	const version =
		typeof input.version === "string" && VERSION.test(input.version)
			? input.version
			: null;
	if (!version) problems.push('version must look like "1.0.0"');
	const description =
		typeof input.description === "string"
			? input.description.trim().slice(0, 160)
			: "";
	const kind = input.kind ?? "mod";
	if (kind !== "mod" && kind !== "plugin")
		problems.push('kind must be "mod" or "plugin"');

	if (kind === "plugin") {
		if (!isModFilePath(input.node))
			problems.push(
				"node must be the plugin's JavaScript file inside its folder",
			);
		if (problems.length || !id || !name || !version)
			return { ok: false, problems };
		return {
			ok: true,
			manifest: {
				kind: "plugin",
				id,
				name,
				version,
				api: input.api,
				description,
				node: input.node as string,
			},
		};
	}

	const capabilities: ModCapability[] = [];
	for (const capability of Array.isArray(input.capabilities)
		? input.capabilities
		: []) {
		if (!MOD_CAPABILITIES.includes(capability as ModCapability))
			problems.push(`unknown capability ${JSON.stringify(capability)}`);
		else if (!capabilities.includes(capability as ModCapability))
			capabilities.push(capability as ModCapability);
	}
	if (input.capabilities !== undefined && !Array.isArray(input.capabilities))
		problems.push("capabilities must be a list");

	const net: string[] = [];
	for (const host of Array.isArray(input.net) ? input.net : []) {
		const name = typeof host === "string" ? host.toLowerCase() : "";
		if (!HOST.test(name))
			problems.push(`net: ${JSON.stringify(host)} is not a host name`);
		else if (!net.includes(name)) net.push(name);
	}
	if (net.length > MAX_HOSTS)
		problems.push(`net lists at most ${MAX_HOSTS} hosts`);
	if (capabilities.includes("net") && !net.length)
		problems.push('the "net" capability needs the hosts it reaches in "net"');
	if (!capabilities.includes("net") && net.length)
		problems.push('hosts in "net" need the "net" capability');

	const data: string[] = [];
	for (const plugin of Array.isArray(input.data) ? input.data : []) {
		if (typeof plugin !== "string" || !ID.test(plugin))
			problems.push(`data: ${JSON.stringify(plugin)} is not a plugin id`);
		else if (!data.includes(plugin)) data.push(plugin);
	}
	if (input.data !== undefined && !Array.isArray(input.data))
		problems.push("data must be a list of plugin ids");
	if (data.length > MOD_DATA_LIMITS.maxPlugins)
		problems.push(`data lists at most ${MOD_DATA_LIMITS.maxPlugins} plugins`);
	if (capabilities.includes("data.read") && !data.length)
		problems.push(
			'the "data.read" capability needs the plugin ids it reads in "data"',
		);
	if (!capabilities.includes("data.read") && data.length)
		problems.push('plugin ids in "data" need the "data.read" capability');

	const main =
		input.main === undefined || input.main === null ? null : input.main;
	if (main !== null && !isModFilePath(main))
		problems.push("main must be a file inside the mod");

	const rawSlots = Array.isArray(input.slots) ? input.slots : [];
	if (!rawSlots.length) problems.push("a mod needs at least one slot");
	if (rawSlots.length > MAX_SLOTS)
		problems.push(`a mod has at most ${MAX_SLOTS} slots`);
	const slots: ModSlot[] = [];
	rawSlots.slice(0, MAX_SLOTS).forEach((raw, index) => {
		const slot = parseSlot(raw, index, problems, {
			api: input.api as number,
			capabilities,
		});
		if (!slot) return;
		if (slots.some((other) => other.id === slot.id))
			problems.push(`two slots use the id "${slot.id}"`);
		slots.push(slot);
	});
	if (
		!main &&
		slots.some((slot) =>
			[...LOGIC_SLOT_TYPES, ...SURFACE_LOGIC_SLOT_TYPES].includes(
				slot.type as never,
			),
		)
	)
		problems.push(
			'actions, commands and status items need a logic file in "main" (for example "main.js")',
		);
	if (
		slots.some((slot) => slot.type === "thread.badge") &&
		!capabilities.includes("threads.read")
	)
		problems.push('thread badges need the "threads.read" capability');

	const events: ModEvent[] = [];
	for (const event of Array.isArray(input.events) ? input.events : []) {
		if (!MOD_EVENTS.includes(event as ModEvent))
			problems.push(`unknown event ${JSON.stringify(event)}`);
		else if (!events.includes(event as ModEvent))
			events.push(event as ModEvent);
	}
	if (
		events.length &&
		!main &&
		!slots.some((slot) =>
			(PAGE_SLOT_TYPES as readonly string[]).includes(slot.type),
		)
	)
		problems.push(
			'events are delivered to the logic file in "main" and to the mod\'s pages; this mod has neither',
		);

	if (problems.length || !id || !name || !version)
		return { ok: false, problems };
	return {
		ok: true,
		manifest: {
			kind: "mod",
			id,
			name,
			version,
			api: input.api,
			description,
			capabilities,
			net,
			data,
			main: main as string | null,
			slots,
			events,
		},
	};
}
