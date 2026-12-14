import { SHORTCUTS } from "./keyboard-shortcuts";
import type { LoadedMod } from "./mod-registry";
import type {
	FullPageSlot,
	ModShortcut,
	OverlaySlot,
	PaletteSlot,
	ReplyBlockSlot,
	SurfaceActionSlot,
	SurfaceSlotType,
} from "./mod-surface-slots";

type RunningMod = Extract<LoadedMod, { ok: true }>;

/** The slot shape of one type (an action slot's `type` lists several). */
export type SlotOf<S extends SurfaceSlotType> = S extends "reply.block"
	? ReplyBlockSlot
	: S extends "page"
		? FullPageSlot
		: S extends "overlay"
			? OverlaySlot
			: S extends "command.palette"
				? PaletteSlot
				: SurfaceActionSlot & { readonly type: S };

export type PlacedSurface<S extends SurfaceSlotType> = {
	readonly mod: RunningMod;
	readonly slot: SlotOf<S>;
	/** Unique across the app: `<mod id>:<slot id>`. */
	readonly key: string;
};

/** Where each running mod's API 2 surfaces show up (mod-surface-slots.ts). */
export type SurfaceSlots = {
	readonly replyBlocks: readonly PlacedSurface<"reply.block">[];
	readonly pages: readonly PlacedSurface<"page">[];
	readonly paletteCommands: readonly PlacedSurface<"command.palette">[];
	readonly threadBadges: readonly PlacedSurface<"thread.badge">[];
	readonly threadActions: readonly PlacedSurface<"thread.action">[];
	readonly selectionActions: readonly PlacedSurface<"selection.action">[];
	readonly overlays: readonly PlacedSurface<"overlay">[];
	readonly composerMenu: readonly PlacedSurface<"composer.menu">[];
};

export const NO_SURFACE_SLOTS: SurfaceSlots = {
	replyBlocks: [],
	pages: [],
	paletteCommands: [],
	threadBadges: [],
	threadActions: [],
	selectionActions: [],
	overlays: [],
	composerMenu: [],
};

/**
 * Shortcuts a mod may not take with Mod and Shift: the browser's and the
 * system's (reopen tab, new window, developer tools, redo, reload).
 */
const BROWSER_SHIFT_KEYS = new Set(["i", "j", "n", "r", "t", "w", "q", "z"]);

const shortcutText = (shortcut: ModShortcut) =>
	`${shortcut.alt ? "alt+" : ""}${shortcut.shift ? "shift+" : ""}${shortcut.key}`;

/** Whether the app (or the browser) already uses this combination. */
export function shortcutTaken(shortcut: ModShortcut): boolean {
	if (shortcut.shift && !shortcut.alt && BROWSER_SHIFT_KEYS.has(shortcut.key))
		return true;
	return SHORTCUTS.some((defined) =>
		defined.chords.some(
			(chord) =>
				chord.key.toLowerCase() === shortcut.key &&
				Boolean(chord.mod) &&
				!chord.ctrl &&
				Boolean(chord.shift) === shortcut.shift &&
				Boolean(chord.alt) === shortcut.alt,
		),
	);
}

/**
 * The API 2 surfaces of the running mods (already in name order, safe mode
 * and turned-off mods left out by the caller). A block name or a shortcut
 * another mod already uses keeps its first owner; a shortcut the app uses is
 * dropped (the palette row stays).
 */
export function placeSurfaceSlots(
	running: readonly RunningMod[],
): SurfaceSlots {
	const slots = {
		replyBlocks: [] as PlacedSurface<"reply.block">[],
		pages: [] as PlacedSurface<"page">[],
		paletteCommands: [] as PlacedSurface<"command.palette">[],
		threadBadges: [] as PlacedSurface<"thread.badge">[],
		threadActions: [] as PlacedSurface<"thread.action">[],
		selectionActions: [] as PlacedSurface<"selection.action">[],
		overlays: [] as PlacedSurface<"overlay">[],
		composerMenu: [] as PlacedSurface<"composer.menu">[],
	};
	const blockNames = new Set<string>();
	const shortcuts = new Set<string>();
	for (const mod of running)
		for (const slot of mod.manifest.slots) {
			const key = `${mod.folder}:${slot.id}`;
			switch (slot.type) {
				case "reply.block": {
					const name = slot.fence
						? `fence:${slot.fence}`
						: `directive:${slot.directive}`;
					if (blockNames.has(name)) break;
					blockNames.add(name);
					slots.replyBlocks.push({ mod, slot, key });
					break;
				}
				case "page":
					slots.pages.push({ mod, slot, key });
					break;
				case "overlay":
					slots.overlays.push({ mod, slot, key });
					break;
				case "command.palette": {
					const shortcut = slot.shortcut;
					const free =
						shortcut &&
						!shortcutTaken(shortcut) &&
						!shortcuts.has(shortcutText(shortcut));
					if (free) shortcuts.add(shortcutText(shortcut));
					slots.paletteCommands.push({
						mod,
						slot: free ? slot : { ...slot, shortcut: null },
						key,
					});
					break;
				}
				case "thread.badge":
					slots.threadBadges.push({
						mod,
						slot: slot as SlotOf<"thread.badge">,
						key,
					});
					break;
				case "thread.action":
					slots.threadActions.push({
						mod,
						slot: slot as SlotOf<"thread.action">,
						key,
					});
					break;
				case "selection.action":
					slots.selectionActions.push({
						mod,
						slot: slot as SlotOf<"selection.action">,
						key,
					});
					break;
				case "composer.menu":
					slots.composerMenu.push({
						mod,
						slot: slot as SlotOf<"composer.menu">,
						key,
					});
					break;
			}
		}
	return slots;
}
