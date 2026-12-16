/**
 * The mod API 2 surfaces: slots that add to the app (they never replace a
 * built-in part). Each is declared in `mod.json` like the API 1 slots
 * (mod-manifest.ts) and read here, so the API 1 list stays as it was.
 *
 * - "reply.block": a renderer for a fenced block language (```chart) or a
 *   container directive (:::kanban) in the agent's replies, drawn inline as a
 *   sandboxed frame. `hint` is the one line the agent reads to use it.
 * - "page": a full page with an entry in the left sidebar (and an optional
 *   badge count), shown in place of the chat.
 * - "command.palette": a row in the command palette, with an optional shortcut.
 * - "thread.badge": short text on thread rows in the sidebar, set by the mod.
 * - "thread.action": an entry in a thread row's menu.
 * - "selection.action": an action on text selected in a message.
 * - "overlay": a small floating frame above the app, never blocking it, that
 *   the person can dismiss.
 * - "composer.menu": an entry in the message box's mod menu.
 */

/** The API that brought these surfaces: a mod using one must say at least this. */
export const SURFACE_SLOTS_API = 2;

export const SURFACE_SLOT_TYPES = [
	"reply.block",
	"page",
	"command.palette",
	"thread.badge",
	"thread.action",
	"selection.action",
	"overlay",
	"composer.menu",
] as const;
export type SurfaceSlotType = (typeof SURFACE_SLOT_TYPES)[number];

export const isSurfaceSlotType = (value: unknown): value is SurfaceSlotType =>
	(SURFACE_SLOT_TYPES as readonly unknown[]).includes(value);

export type ReplyBlockSlot = {
	readonly type: "reply.block";
	readonly id: string;
	readonly title: string;
	readonly entry: string;
	/** The fenced block language it draws (```chart); null with a directive. */
	readonly fence: string | null;
	/** The container directive it draws (:::kanban); null with a fence. */
	readonly directive: string | null;
	/** What the agent writes inside the block, in one line. */
	readonly hint: string;
};

/** The icons a mod page may pick for its sidebar entry. */
export const MOD_PAGE_ICONS = [
	"blocks",
	"notebook",
	"chart",
	"list",
	"calendar",
	"star",
	"bolt",
	"book",
] as const;
export type ModPageIcon = (typeof MOD_PAGE_ICONS)[number];

export type FullPageSlot = {
	readonly type: "page";
	readonly id: string;
	readonly title: string;
	readonly entry: string;
	readonly icon: ModPageIcon;
};

export type OverlaySlot = {
	readonly type: "overlay";
	readonly id: string;
	readonly title: string;
	readonly entry: string;
};

export type PaletteSlot = {
	readonly type: "command.palette";
	readonly id: string;
	readonly title: string;
	/** "mod+shift+u": checked against the app's own shortcuts when placed. */
	readonly shortcut: ModShortcut | null;
};

export type SurfaceActionSlot = {
	readonly type:
		| "thread.badge"
		| "thread.action"
		| "selection.action"
		| "composer.menu";
	readonly id: string;
	readonly title: string;
};

export type SurfaceSlot =
	| ReplyBlockSlot
	| FullPageSlot
	| OverlaySlot
	| PaletteSlot
	| SurfaceActionSlot;

/** Surfaces whose clicks or updates run the mod's logic file (`main`). */
export const SURFACE_LOGIC_SLOT_TYPES: readonly SurfaceSlotType[] = [
	"command.palette",
	"thread.badge",
	"thread.action",
	"selection.action",
	"composer.menu",
];

/** A mod's shortcut: one key with Mod (Cmd or Ctrl) and Shift, Alt or both. */
export type ModShortcut = {
	readonly key: string;
	readonly mod: true;
	readonly shift: boolean;
	readonly alt: boolean;
};

const SHORTCUT_KEY = /^[a-z0-9]$/;
export function parseModShortcut(value: unknown): ModShortcut | null {
	if (typeof value !== "string" || value.length > 24) return null;
	const parts = value.toLowerCase().split("+");
	const key = parts.pop() ?? "";
	if (!SHORTCUT_KEY.test(key)) return null;
	const modifiers = new Set(parts);
	if (!modifiers.has("mod")) return null;
	if (modifiers.size !== parts.length) return null;
	for (const modifier of modifiers)
		if (modifier !== "mod" && modifier !== "shift" && modifier !== "alt")
			return null;
	// Mod and one key alone belongs to the browser and the system (copy, close, reload).
	if (!modifiers.has("shift") && !modifiers.has("alt")) return null;
	return {
		key,
		mod: true,
		shift: modifiers.has("shift"),
		alt: modifiers.has("alt"),
	};
}

const BLOCK_NAME = /^[a-z][a-z0-9-]{1,23}$/;
/**
 * Languages the app draws itself, or that people mean as code: a mod never
 * takes them over.
 */
export const RESERVED_BLOCK_NAMES: ReadonlySet<string> = new Set([
	"artifact",
	"bash",
	"c",
	"cpp",
	"css",
	"csv",
	"diff",
	"go",
	"html",
	"java",
	"javascript",
	"js",
	"json",
	"jsonc",
	"jsx",
	"kotlin",
	"markdown",
	"md",
	"mermaid",
	"php",
	"plaintext",
	"py",
	"python",
	"rb",
	"ruby",
	"rust",
	"rs",
	"sh",
	"shell",
	"sql",
	"swift",
	"text",
	"toml",
	"ts",
	"tsx",
	"txt",
	"typescript",
	"xml",
	"yaml",
	"yml",
	"zsh",
	"requirements",
]);

const HINT_MAX = 160;

/** One line of plain text for the agent's instructions: no line breaks, no backticks run. */
function hintText(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const line = value.replace(/\s+/g, " ").trim();
	return line && line.length <= HINT_MAX ? line : null;
}

/**
 * One API 2 slot, after its type, id and title were read. Problems are short
 * lines an agent or a person can act on; null when the slot is left out.
 */
export function parseSurfaceSlot(
	slot: Readonly<Record<string, unknown>>,
	base: {
		readonly type: SurfaceSlotType;
		readonly id: string;
		readonly title: string;
	},
	where: string,
	problems: string[],
	isFilePath: (value: unknown) => value is string,
): SurfaceSlot | null {
	const { type, id, title } = base;
	if (type === "reply.block") {
		const fence = slot.fence === undefined ? null : slot.fence;
		const directive = slot.directive === undefined ? null : slot.directive;
		if ((fence === null) === (directive === null)) {
			problems.push(
				`${where}: a reply block draws either a "fence" (like "chart") or a "directive" (like "kanban")`,
			);
			return null;
		}
		const name = (fence ?? directive) as unknown;
		if (typeof name !== "string" || !BLOCK_NAME.test(name)) {
			problems.push(
				`${where}: the block's name must be one word in lower case, like "chart"`,
			);
			return null;
		}
		if (RESERVED_BLOCK_NAMES.has(name)) {
			problems.push(`${where}: "${name}" is a language the app draws itself`);
			return null;
		}
		if (!isFilePath(slot.entry)) {
			problems.push(`${where}: entry must be a file inside the mod`);
			return null;
		}
		const hint = hintText(slot.hint);
		if (!hint) {
			problems.push(
				`${where}: hint is required: one line (${HINT_MAX} characters at most) telling the agent what to write in the block`,
			);
			return null;
		}
		return {
			type,
			id,
			title,
			entry: slot.entry,
			fence: fence === null ? null : name,
			directive: directive === null ? null : name,
			hint,
		};
	}
	if (type === "page" || type === "overlay") {
		if (!isFilePath(slot.entry)) {
			problems.push(`${where}: entry must be a file inside the mod`);
			return null;
		}
		if (type === "overlay") return { type, id, title, entry: slot.entry };
		const icon = slot.icon === undefined ? "blocks" : slot.icon;
		if (!(MOD_PAGE_ICONS as readonly unknown[]).includes(icon)) {
			problems.push(
				`${where}: icon must be one of ${MOD_PAGE_ICONS.map((name) => `"${name}"`).join(", ")}`,
			);
			return null;
		}
		return {
			type,
			id,
			title,
			entry: slot.entry,
			icon: icon as ModPageIcon,
		};
	}
	if (type === "command.palette") {
		if (slot.shortcut === undefined || slot.shortcut === null)
			return { type, id, title, shortcut: null };
		const shortcut = parseModShortcut(slot.shortcut);
		if (!shortcut) {
			problems.push(
				`${where}: shortcut must look like "mod+shift+u" (Mod, then Shift or Alt or both, then one letter or digit)`,
			);
			return null;
		}
		return { type, id, title, shortcut };
	}
	return { type, id, title };
}
