import type { PluginView } from "./mods-bridge";

/**
 * Live data from a full-access plugin to a mod's panel. A plugin (Node, full
 * access, behind the person's switch) publishes JSON; a mod that names the
 * plugin in its manifest (`"capabilities": ["data.read"], "data": ["pr-checks"]`)
 * reads it, subscribes to it and calls the plugin's handlers. The mod's code
 * stays in its sandboxed frame: it never runs code in the plugin, it only
 * names a handler the plugin registered and sends JSON.
 */

export const MOD_DATA_LIMITS = {
	/** One published value or one handler answer, as JSON text. */
	maxBytes: 256 * 1024,
	/** What a panel sends a handler. */
	maxArgsBytes: 64 * 1024,
	/** Publishes per second per plugin. */
	maxPerSecond: 10,
	/** Keys one plugin keeps. */
	maxKeys: 32,
	/** Subscriptions one mod frame holds. */
	maxSubscriptions: 20,
	/** Plugins one mod may name. */
	maxPlugins: 8,
} as const;

/** A key or handler name: letters, digits, dots, dashes, underscores; it cannot smuggle a path. */
export const DATA_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Why a panel got no data; every one is a short, typed answer, never a hang. */
export const MOD_DATA_CODES = [
	"no-capability",
	"plugin-not-listed",
	"plugin-not-installed",
	"plugin-not-allowed",
	"plugin-not-running",
	"needs-desktop",
	"no-data",
	"bad-request",
	"plugin-error",
] as const;
export type ModDataCode = (typeof MOD_DATA_CODES)[number];

export const MOD_DATA_MESSAGES: Record<ModDataCode, string> = {
	"no-capability": 'This mod did not ask for "data.read".',
	"plugin-not-listed": "This mod does not list that plugin in its data.",
	"plugin-not-installed": "That plugin is not installed.",
	"plugin-not-allowed":
		"That plugin is not allowed. Allow it in Settings, Mods.",
	"plugin-not-running": "That plugin is not running.",
	"needs-desktop": "Live data needs the desktop app.",
	"no-data": "No data yet.",
	"bad-request": "The request is not valid.",
	"plugin-error": "The plugin could not answer.",
};

export class ModDataError extends Error {
	readonly code: ModDataCode;
	constructor(code: ModDataCode, detail?: string) {
		super(
			detail ? `${MOD_DATA_MESSAGES[code]} ${detail}` : MOD_DATA_MESSAGES[code],
		);
		this.code = code;
	}
}

/** What a panel may read now: the plugin's state from the app's plugin list. */
export function pluginDataCode(
	plugins: readonly PluginView[] | undefined,
	pluginId: string,
): ModDataCode | null {
	if (!plugins) return "needs-desktop";
	const plugin = plugins.find((candidate) => candidate.folder === pluginId);
	if (!plugin) return "plugin-not-installed";
	if (plugin.state === "blocked") return "plugin-not-allowed";
	return plugin.state === "running" ? null : "plugin-not-running";
}

/** A published value as the app keeps and delivers it. */
export type ModDataValue = { readonly value: unknown; readonly at: number };

/** What the desktop pushes to the page when a plugin publishes (value) or its data goes away (null). */
export type ModDataEvent = {
	readonly plugin: string;
	readonly key: string;
	readonly data: ModDataValue | null;
};

/** The envelope the desktop answers a data call with (never a thrown error across the bridge). */
export type ModDataAnswer =
	| { readonly ok: true; readonly value: unknown; readonly at?: number }
	| {
			readonly ok: false;
			readonly code: ModDataCode;
			readonly message?: string;
	  };
