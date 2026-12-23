import { isModFilePath, parseModManifest } from "./mod-manifest";
import type { DynamicToolCallItem, SessionItem } from "./session-item";

/**
 * Changing ytimesy itself from any chat: app_customize reads and writes the
 * person's customizations (user styles `styles/*.css`, sandboxed mods
 * `<id>/mod.json` and their files) in the app's customizations folder, never
 * a path outside it. The desktop app runs it on its mods repo
 * (packages/desktop/src/mods/app-customize.ts): the change shows live, each
 * turn is one version the person can undo, and a mod that breaks goes back
 * to its last working version by itself.
 */
export const APP_CUSTOMIZE_TOOL = "app_customize";

export const APP_CUSTOMIZE_ACTIONS = [
	"guide",
	"list",
	"read",
	"write",
	"delete",
	"approve_plugin",
] as const;
/** What approve_plugin answers (a card's result), as the agent reads it. */
export type PluginApprovalStatus = "approved" | "declined" | "failed";
export type AppCustomizeAction = (typeof APP_CUSTOMIZE_ACTIONS)[number];

export const APP_CUSTOMIZE_DESCRIPTION = `Change ytimesy itself (the app this chat runs in), live: user styles (styles/<name>.css) and sandboxed mods (<id>/mod.json and the files it names) in the app's customizations folder. Use it only when the user asks to change ytimesy, never for their project. Start with action "guide" (how styles and mods work, and the files there now), then write. Paths are relative to that folder. Actions: guide, list, read (path), write (path, content: the whole file), delete (path: a file, or a mod's folder), approve_plugin (path: a full-access plugin's folder you wrote: shows the person an approval card and waits; returns approved or declined). The change shows in the app at once; each turn is one version the user can undo, and a mod that breaks goes back to its last working version.`;

/** The tool's input, as JSON Schema (the desktop app offers it to its chats). */
export const APP_CUSTOMIZE_INPUT_SCHEMA = {
	type: "object",
	properties: {
		action: { type: "string", enum: [...APP_CUSTOMIZE_ACTIONS] },
		path: {
			type: "string",
			description:
				'Relative to the customizations folder: "styles/<name>.css", "<mod-id>/<file>", or "<mod-id>" (delete a mod).',
		},
		content: {
			type: "string",
			description: "write: the file's whole new text.",
		},
	},
	required: ["action"],
	additionalProperties: false,
} as const;

/** The chat agent's rule: ytimesy itself goes to app_customize, the user's project to code. */
export function appCustomizeInstructions(
	toolName: string = APP_CUSTOMIZE_TOOL,
	/** The look tool's name where this route has one; null where it has none (no pictures are promised then). */
	lookName: string | null = "look",
	/** The inspect tool's name, where this route has one. */
	inspectName: string | null = lookName ? "inspect" : null,
): string {
	const check = lookName
		? `${lookName} shows the app as pictures${inspectName ? ` and ${inspectName} says what is on its page` : ""}; they are how you see ytimesy, never computer use. The app tells you what a change broke.`
		: "After a write or delete, the app tells you what the change broke.";
	return `Changing ytimesy itself: ytimesy's own interface (its look, background, sidebar, panels, buttons, layout) is changed with ${toolName}, live, never by editing this repository. People also call it "you": asked to turn yourself into something or change how you look, change ytimesy; a request about their own project, page or picture stays that. When the user asks to change ytimesy itself ("ytimesy's sidebar", "this app", "add a panel to ytimesy", "make the background Mario-style"), call ${toolName} with action "guide" first, follow that guide, then say in one line what changed (they can undo it). ${check} "My app's sidebar" is normal coding work in this repository. If it is unclear which they mean, ask one short question: "Your project, or ytimesy itself?" In ytimesy's own source code, changes are normal coding work.`;
}

const STYLE_NAME = /^[\w.-]{1,80}\.css$/;
const MOD_FOLDER = /^[a-z0-9][a-z0-9-]{0,39}$/;
const RESERVED = new Set(["styles", "node_modules"]);
const TEXT_FILE = /\.(json|js|mjs|cjs|html|css|md|txt|svg)$/i;
const MAX_STYLE_CHARS = 256 * 1024;
const MAX_MOD_FILE_CHARS = 512 * 1024;
const WHERE =
	'Paths are "styles/<name>.css", "<mod-id>/<file>" (lower-case id, for example "cost-panel/mod.json") or "<mod-id>".';

export type AppFileTarget =
	| { readonly kind: "style"; readonly path: string }
	| {
			readonly kind: "mod";
			readonly folder: string;
			readonly file: string;
			readonly path: string;
	  }
	| { readonly kind: "folder"; readonly folder: string; readonly path: string };

/** Where a path may point: a user style, a mod's text file, or a mod's folder. */
export function appCustomizeTarget(
	raw: unknown,
): AppFileTarget | { readonly error: string } {
	if (typeof raw !== "string") return { error: WHERE };
	const value = raw.trim().replace(/^\.\//, "").replace(/\/+$/, "");
	if (!value || value.includes("\\") || value.includes("\0"))
		return { error: WHERE };
	const parts = value.split("/");
	if (parts.some((part) => part === "" || part.startsWith(".")))
		return { error: WHERE };
	const [head = "", ...rest] = parts;
	if (head === "styles")
		return rest.length === 1 && STYLE_NAME.test(rest[0] ?? "")
			? { kind: "style", path: value }
			: { error: WHERE };
	if (!MOD_FOLDER.test(head) || RESERVED.has(head)) return { error: WHERE };
	if (!rest.length) return { kind: "folder", folder: head, path: head };
	const file = rest.join("/");
	if (!isModFilePath(file) || !TEXT_FILE.test(file)) return { error: WHERE };
	return { kind: "mod", folder: head, file, path: value };
}

/** Why a write would not be accepted (empty: it is). */
export function appCustomizeProblems(
	target: AppFileTarget,
	content: string,
): string[] {
	if (target.kind === "folder")
		return ["Write a file inside the mod, for example its mod.json."];
	const max = target.kind === "style" ? MAX_STYLE_CHARS : MAX_MOD_FILE_CHARS;
	if (content.length > max)
		return [
			`${target.path} is too large (${content.length.toLocaleString("en-US")} characters; at most ${max.toLocaleString("en-US")}).`,
		];
	if (target.kind !== "mod" || target.file !== "mod.json") return [];
	let raw: unknown;
	try {
		raw = JSON.parse(content);
	} catch (error) {
		return [
			`mod.json is not valid JSON: ${error instanceof Error ? error.message : "it does not parse"}.`,
		];
	}
	// A plugin's manifest is checked like a mod's; it only runs once the person allows it.
	const parsed = parseModManifest(raw);
	return parsed.ok ? [] : [...parsed.problems];
}

/** What a write or delete reported (the card's data). */
export type AppChange = {
	readonly action: "write" | "delete";
	readonly path: string;
	/** The version before the change: Undo puts the path back as it was there. */
	readonly before: string | null;
	/** Safe mode is on: the change is saved but does not show yet. */
	readonly safeMode: boolean;
};

/** The card of an app_customize write or delete that went through; null for anything else. */
export function appChangeOf(item: DynamicToolCallItem): AppChange | null {
	if (item.tool !== APP_CUSTOMIZE_TOOL || item.status !== "completed")
		return null;
	try {
		const input = JSON.parse(item.input ?? "") as { action?: unknown };
		if (input.action !== "write" && input.action !== "delete") return null;
		const output = JSON.parse(item.output ?? "") as {
			changed?: unknown;
			path?: unknown;
			before?: unknown;
			safeMode?: unknown;
		};
		if (output.changed !== true || typeof output.path !== "string") return null;
		return {
			action: input.action,
			path: output.path,
			before: typeof output.before === "string" ? output.before : null,
			safeMode: output.safeMode === true,
		};
	} catch {
		return null;
	}
}

/**
 * One Keep and Undo for a stretch of app changes, on its last line, and only
 * once that stretch is finished. A new message from the person starts another
 * stretch. While the latest stretch is still running, it has no decision yet.
 */
export function appChangeDecisions(
	items: readonly SessionItem[],
	turnOpen: boolean,
): ReadonlyMap<string, readonly AppChange[]> {
	const decisions = new Map<string, readonly AppChange[]>();
	let batch: { id: string; change: AppChange }[] = [];
	const close = (open: boolean) => {
		const last = batch.at(-1);
		if (!open && last)
			decisions.set(
				last.id,
				batch.map((entry) => entry.change),
			);
		batch = [];
	};
	for (const item of items) {
		if (item.kind === "userMessage") {
			close(false);
			continue;
		}
		if (item.kind !== "dynamicToolCall") continue;
		const change = appChangeOf(item);
		if (change) batch.push({ id: item.id, change });
	}
	close(turnOpen);
	return decisions;
}

/** Each path back to the version from before this stretch first touched it. */
export function appChangeRestores(
	changes: readonly AppChange[],
): readonly { path: string; before: string }[] {
	const seen = new Set<string>();
	const restores: { path: string; before: string }[] = [];
	for (const change of changes) {
		if (!change.before || seen.has(change.path)) continue;
		seen.add(change.path);
		restores.push({ path: change.path, before: change.before });
	}
	return restores;
}
