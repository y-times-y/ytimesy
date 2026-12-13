import type { UserStyleFile } from "./mods-bridge";

/**
 * The customizations kept with the account (table `user_customizations`):
 * what the person's desktop app last uploaded, so the web and other
 * computers apply the same styles. Size-bounded and validated on the way in
 * and out; anything malformed is dropped, never applied.
 */
export type AccountCustomizations = {
	readonly styles: readonly UserStyleFile[];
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

/** A bundle as stored or sent; null when it is not one or is too large. */
export function parseCustomizations(
	raw: unknown,
): AccountCustomizations | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const bundle = {
		styles: parseStyles((raw as Record<string, unknown>).styles),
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
