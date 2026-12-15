import { isModFilePath } from "./mod-manifest";
import { type PartChoices, parsePartChoices } from "./mod-parts";
import type { ModSource } from "./mod-registry";
import type { UserStyleFile } from "./mods-bridge";

/**
 * The customizations kept with the account (table `user_customizations`):
 * what the person's desktop app last uploaded, so the web and other
 * computers apply the same styles and run the same mods (in the same
 * sandbox). Full-access plugins never leave the computer. Size-bounded and
 * validated on the way in and out; anything malformed is dropped, never
 * applied.
 */
export type AccountCustomizations = {
	readonly styles: readonly UserStyleFile[];
	readonly mods?: readonly ModSource[];
	/** Mods the person turned off (folder names). */
	readonly off?: readonly string[];
	/**
	 * Which mod draws each replaceable part (mod-parts.ts), picked in
	 * Settings, Mods on any device. Saved on its own; a bundle upload from the
	 * desktop app keeps it.
	 */
	readonly parts?: PartChoices;
};

export const EMPTY_CUSTOMIZATIONS: AccountCustomizations = { styles: [] };

const MAX_STYLES = 64;
const MAX_STYLE_CHARS = 256 * 1024;
/** The whole bundle, in characters of its JSON. */
export const MAX_BUNDLE_CHARS = 2_000_000;
const STYLE_PATH = /^styles\/[\w.-]{1,80}\.css$/;

function parseStyles(raw: unknown): UserStyleFile[] {
	if (!Array.isArray(raw)) return [];
	return raw.slice(0, MAX_STYLES).flatMap((item) => {
		const style = (item && typeof item === "object" ? item : {}) as Record<
			string,
			unknown
		>;
		return typeof style.path === "string" &&
			STYLE_PATH.test(style.path) &&
			typeof style.css === "string" &&
			style.css.length <= MAX_STYLE_CHARS
			? [{ path: style.path, css: style.css }]
			: [];
	});
}

const MAX_MODS = 32;
const MAX_MOD_FILES = 64;
const MOD_FOLDER = /^[a-z0-9][a-z0-9-]{0,39}$/;

function parseMods(raw: unknown): ModSource[] {
	if (!Array.isArray(raw)) return [];
	return raw.slice(0, MAX_MODS).flatMap((item) => {
		const mod = (item && typeof item === "object" ? item : {}) as Record<
			string,
			unknown
		>;
		const files = (
			mod.files && typeof mod.files === "object" ? mod.files : {}
		) as Record<string, unknown>;
		if (typeof mod.folder !== "string" || !MOD_FOLDER.test(mod.folder))
			return [];
		const kept = Object.entries(files)
			.filter(([path, text]) => isModFilePath(path) && typeof text === "string")
			.slice(0, MAX_MOD_FILES);
		return kept.length
			? [
					{
						folder: mod.folder,
						files: Object.fromEntries(kept) as Record<string, string>,
					},
				]
			: [];
	});
}

function parseOff(raw: unknown): string[] {
	return Array.isArray(raw)
		? raw
				.filter(
					(item): item is string =>
						typeof item === "string" && MOD_FOLDER.test(item),
				)
				.slice(0, MAX_MODS)
		: [];
}

/** A bundle as stored or sent; null when it is not one or is too large. */
export function parseCustomizations(
	raw: unknown,
): AccountCustomizations | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const input = raw as Record<string, unknown>;
	const mods = parseMods(input.mods);
	const off = parseOff(input.off);
	const parts = parsePartChoices(input.parts);
	const bundle: AccountCustomizations = {
		styles: parseStyles(input.styles),
		...(mods.length ? { mods } : {}),
		...(off.length ? { off } : {}),
		...(Object.keys(parts).length ? { parts } : {}),
	};
	return JSON.stringify(bundle).length <= MAX_BUNDLE_CHARS ? bundle : null;
}

/** A short fingerprint of a bundle: the page uploads only when it changed. */
export function customizationsSignature(bundle: AccountCustomizations): string {
	const text = JSON.stringify(bundle);
	let hash = 2166136261;
	for (let i = 0; i < text.length; i++) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return `${text.length}:${(hash >>> 0).toString(36)}`;
}
