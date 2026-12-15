import type { UserStyleFile } from "#/domain/mods-bridge";
import { appSchemeBootScript } from "./app-scheme";

/**
 * User styles on the page: one constructable sheet adopted by the document
 * (after the app's own sheets, so equal rules win; no element in <head>, so
 * hydration never sees it), filled before the first paint from this
 * browser's copy of the last styles applied (the boot script below), then
 * kept current by the customizations host. The copy is only a cache of the
 * person's own files; safe mode clears it.
 */
export const USER_STYLES_GLOBAL = "__YT_USER_STYLES__";
export const USER_STYLES_CACHE_KEY = "ytimesy.user-styles";
/** `?safe-mode=1` in the address: this page load starts with every customization off. */
export const SAFE_MODE_PARAM = "safe-mode";
/** The web's own safe-mode switch (the desktop app keeps its own). */
export const WEB_SAFE_MODE_KEY = "ytimesy.safe-mode";

/** The styles as one sheet, each file named in a comment so a style is easy to find in devtools. */
export function userStylesSheet(styles: readonly UserStyleFile[]): string {
	return styles
		.map((style) => `/* ${style.path.replace(/\*\//g, "")} */\n${style.css}`)
		.join("\n");
}

type Holder = Record<string, CSSStyleSheet | undefined>;

/** Self-contained; inlined in the page head. */
export function applyCachedUserStyles(
	globalName: string,
	cacheKey: string,
	safeParam: string,
	safeKey: string,
) {
	try {
		const sheet = new CSSStyleSheet();
		const off =
			new URLSearchParams(window.location.search).get(safeParam) === "1" ||
			window.localStorage.getItem(safeKey) === "1";
		sheet.replaceSync(off ? "" : (window.localStorage.getItem(cacheKey) ?? ""));
		document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
		(window as unknown as Holder)[globalName] = sheet;
	} catch {
		// No storage or no constructable sheets: the styles arrive once the page runs.
	}
}

/** The user styles, then the built-in light look when a light theme was on (app-scheme.ts). */
export const USER_STYLES_BOOT_SCRIPT = `(${applyCachedUserStyles})(${JSON.stringify(USER_STYLES_GLOBAL)},${JSON.stringify(USER_STYLES_CACHE_KEY)},${JSON.stringify(SAFE_MODE_PARAM)},${JSON.stringify(WEB_SAFE_MODE_KEY)});${appSchemeBootScript(SAFE_MODE_PARAM, WEB_SAFE_MODE_KEY, USER_STYLES_GLOBAL)}`;

/** Puts the sheet on the page (adopting one if the boot script did not), synchronously, with no cache. */
export function paintUserStyles(css: string) {
	const holder = window as unknown as Holder;
	let sheet = holder[USER_STYLES_GLOBAL];
	if (!sheet) {
		sheet = new CSSStyleSheet();
		document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
		holder[USER_STYLES_GLOBAL] = sheet;
	}
	sheet.replaceSync(css);
}

/** Puts the sheet on the page and caches it for the next first paint. */
export function showUserStyles(css: string) {
	paintUserStyles(css);
	try {
		if (css) window.localStorage.setItem(USER_STYLES_CACHE_KEY, css);
		else window.localStorage.removeItem(USER_STYLES_CACHE_KEY);
	} catch {
		// Without storage the next first paint waits for the page.
	}
}
