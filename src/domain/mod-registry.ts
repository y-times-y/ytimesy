import {
	type ModSlot,
	parseModManifest,
	type ThemeScheme,
	type WebModManifest,
} from "./mod-manifest";
import {
	NO_SURFACE_SLOTS,
	placeSurfaceSlots,
	type SurfaceSlots,
} from "./mod-surface-registry";

/** A mod as stored: its folder name and its text files by relative path (mod.json among them). */
export type ModSource = {
	readonly folder: string;
	readonly files: Readonly<Record<string, string>>;
};

export type LoadedMod =
	| {
			readonly ok: true;
			readonly folder: string;
			readonly manifest: WebModManifest;
			readonly files: Readonly<Record<string, string>>;
	  }
	| {
			readonly ok: false;
			readonly folder: string;
			readonly problems: readonly string[];
	  };

/** Reads one mod's manifest; a plugin (desktop-only Node code) is not a web mod and is left out (null). */
export function loadMod(source: ModSource): LoadedMod | null {
	const text = source.files["mod.json"];
	if (text === undefined)
		return { ok: false, folder: source.folder, problems: ["no mod.json"] };
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return {
			ok: false,
			folder: source.folder,
			problems: ["mod.json is not valid JSON"],
		};
	}
	const parsed = parseModManifest(raw);
	if (!parsed.ok)
		return { ok: false, folder: source.folder, problems: parsed.problems };
	if (parsed.manifest.kind === "plugin") return null;
	if (parsed.manifest.id !== source.folder)
		return {
			ok: false,
			folder: source.folder,
			problems: [
				`the id "${parsed.manifest.id}" must match the folder name "${source.folder}"`,
			],
		};
	const missing = [
		...(parsed.manifest.main ? [parsed.manifest.main] : []),
		...parsed.manifest.slots.flatMap((slot) =>
			"entry" in slot ? [slot.entry] : [],
		),
	].filter((path) => source.files[path] === undefined);
	if (missing.length)
		return {
			ok: false,
			folder: source.folder,
			problems: missing.map(
				(path) => `${path} is named in mod.json but missing`,
			),
		};
	return {
		ok: true,
		folder: source.folder,
		manifest: parsed.manifest,
		files: source.files,
	};
}

type Placed<S extends ModSlot["type"]> = {
	readonly mod: Extract<LoadedMod, { ok: true }>;
	readonly slot: ModSlot & { readonly type: S };
	/** Unique across the app: `<mod id>:<slot id>`. */
	readonly key: string;
};

export type PlacedTheme = {
	readonly key: string;
	readonly css: string;
	readonly scheme?: ThemeScheme;
};

export type ModSlots = {
	readonly panelTabs: readonly Placed<"panel.tab">[];
	readonly sidebarSections: readonly Placed<"sidebar.section">[];
	readonly composerActions: readonly Placed<"composer.action">[];
	readonly commands: readonly Placed<"composer.command">[];
	readonly messageActions: readonly Placed<"message.action">[];
	readonly statusItems: readonly Placed<"status.item">[];
	readonly themes: readonly PlacedTheme[];
	/** The page drawn behind the whole app: one at a time, the first running mod's. */
	readonly backgrounds: readonly Placed<"background">[];
	/** Parts mods can draw (mod-parts.ts); which one draws each is the person's pick. */
	readonly parts: readonly Placed<"part">[];
	/** Mods with a logic file: each runs in one hidden frame. */
	readonly logic: readonly Extract<LoadedMod, { ok: true }>[];
} & SurfaceSlots;

export const NO_SLOTS: ModSlots = {
	panelTabs: [],
	sidebarSections: [],
	composerActions: [],
	commands: [],
	messageActions: [],
	statusItems: [],
	themes: [],
	backgrounds: [],
	parts: [],
	logic: [],
	...NO_SURFACE_SLOTS,
};

/**
 * Where each running mod shows up. Safe mode, or a mod turned off, places
 * nothing; a slash command another mod (or the app) already uses keeps its
 * first owner.
 */
export function placeModSlots(
	mods: readonly LoadedMod[],
	options: {
		readonly safeMode: boolean;
		readonly off: ReadonlySet<string>;
		readonly takenCommands?: ReadonlySet<string>;
	},
): ModSlots {
	if (options.safeMode) return NO_SLOTS;
	const running = mods
		.filter((mod): mod is Extract<LoadedMod, { ok: true }> => mod.ok)
		.filter((mod) => !options.off.has(mod.folder))
		.sort((a, b) => a.folder.localeCompare(b.folder));
	const taken = new Set(options.takenCommands ?? []);
	const surfaces = placeSurfaceSlots(running);
	const slots = {
		...surfaces,
		panelTabs: [] as Placed<"panel.tab">[],
		sidebarSections: [] as Placed<"sidebar.section">[],
		composerActions: [] as Placed<"composer.action">[],
		commands: [] as Placed<"composer.command">[],
		messageActions: [] as Placed<"message.action">[],
		statusItems: [] as Placed<"status.item">[],
		themes: [] as PlacedTheme[],
		backgrounds: [] as Placed<"background">[],
		parts: [] as Placed<"part">[],
		logic: running.filter((mod) => mod.manifest.main !== null),
	};
	for (const mod of running)
		for (const slot of mod.manifest.slots) {
			const key = `${mod.folder}:${slot.id}`;
			if (slot.type === "panel.tab")
				slots.panelTabs.push({
					mod,
					slot: slot as Placed<"panel.tab">["slot"],
					key,
				});
			else if (slot.type === "sidebar.section")
				slots.sidebarSections.push({
					mod,
					slot: slot as Placed<"sidebar.section">["slot"],
					key,
				});
			else if (slot.type === "composer.action")
				slots.composerActions.push({
					mod,
					slot: slot as Placed<"composer.action">["slot"],
					key,
				});
			else if (slot.type === "message.action")
				slots.messageActions.push({
					mod,
					slot: slot as Placed<"message.action">["slot"],
					key,
				});
			else if (slot.type === "status.item")
				slots.statusItems.push({
					mod,
					slot: slot as Placed<"status.item">["slot"],
					key,
				});
			else if (slot.type === "background") {
				if (!slots.backgrounds.length)
					slots.backgrounds.push({
						mod,
						slot: slot as Placed<"background">["slot"],
						key,
					});
			} else if (slot.type === "part") slots.parts.push({ mod, slot, key });
			else if (slot.type === "theme")
				slots.themes.push({
					key,
					css: mod.files[slot.entry] ?? "",
					...(slot.scheme ? { scheme: slot.scheme } : {}),
				});
			else if (slot.type === "composer.command" && !taken.has(slot.name)) {
				taken.add(slot.name);
				slots.commands.push({ mod, slot, key });
			}
		}
	return slots;
}
