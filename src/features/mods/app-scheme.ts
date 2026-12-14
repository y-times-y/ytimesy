import { LIGHT_SCHEME_ATTRIBUTE } from "#/domain/light-scheme";
import type { ThemeScheme } from "#/domain/mod-manifest";

/**
 * The built-in light look on the page (light-scheme.css, made from the
 * app's own CSS): turned on by a theme mod with `"scheme": "light"` while
 * customization is on. Like user styles it is one constructable sheet the
 * document adopts (just before the user styles' sheet, so a theme's own
 * rules win), plus `<html data-app-scheme="light">`. This browser keeps a
 * copy, so the next load paints light from the first frame (the boot script
 * below, only on a page the server marked `data-customization="on"`); safe
 * mode and turning the theme off clear it.
 */
export const APP_SCHEME_GLOBAL = "__YT_APP_SCHEME__";
export const APP_SCHEME_CACHE_KEY = "ytimesy.app-scheme";

type Holder = Record<string, CSSStyleSheet | undefined>;

/** Self-contained; inlined in the page head after the user styles' boot script. */
export function applyCachedAppScheme(
	globalName: string,
	cacheKey: string,
	safeParam: string,
	safeKey: string,
	userStylesGlobal: string,
	attribute: string,
) {
	try {
		const css = window.localStorage.getItem(cacheKey);
		if (
			!css ||
			// The server marks the page when customization is on for this person.
			document.documentElement.getAttribute("data-customization") !== "on" ||
			new URLSearchParams(window.location.search).get(safeParam) === "1" ||
			window.localStorage.getItem(safeKey) === "1"
		)
			return;
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(css);
		const holder = window as unknown as Holder;
		const sheets = [...document.adoptedStyleSheets];
		const user = holder[userStylesGlobal];
		const at = user ? sheets.indexOf(user) : -1;
		if (at >= 0) sheets.splice(at, 0, sheet);
		else sheets.push(sheet);
		document.adoptedStyleSheets = sheets;
		holder[globalName] = sheet;
		document.documentElement.setAttribute(attribute, "light");
	} catch {
		// No storage or no constructable sheets: the look arrives once the page runs.
	}
}

export function appSchemeBootScript(
	safeParam: string,
	safeKey: string,
	userStylesGlobal: string,
) {
	return `(${applyCachedAppScheme})(${[
		APP_SCHEME_GLOBAL,
		APP_SCHEME_CACHE_KEY,
		safeParam,
		safeKey,
		userStylesGlobal,
		LIGHT_SCHEME_ATTRIBUTE,
	]
		.map((value) => JSON.stringify(value))
		.join(",")})`;
}

let shown = 0;

/**
 * Puts the light look on the page (null or "dark": takes it away). `load`
 * gives the sheet's text (fetched once from the built sheet).
 */
export async function showAppScheme(
	scheme: ThemeScheme | null,
	load: () => Promise<string>,
	userStylesGlobal: string,
) {
	const turn = ++shown;
	const holder = window as unknown as Holder;
	const root = document.documentElement;
	if (scheme !== "light") {
		root.removeAttribute(LIGHT_SCHEME_ATTRIBUTE);
		holder[APP_SCHEME_GLOBAL]?.replaceSync("");
		try {
			window.localStorage.removeItem(APP_SCHEME_CACHE_KEY);
		} catch {
			// nothing cached
		}
		return;
	}
	const css = await load();
	if (turn !== shown) return;
	let sheet = holder[APP_SCHEME_GLOBAL];
	if (!sheet) {
		sheet = new CSSStyleSheet();
		const sheets = [...document.adoptedStyleSheets];
		const user = holder[userStylesGlobal];
		const at = user ? sheets.indexOf(user) : -1;
		if (at >= 0) sheets.splice(at, 0, sheet);
		else sheets.push(sheet);
		document.adoptedStyleSheets = sheets;
		holder[APP_SCHEME_GLOBAL] = sheet;
	}
	sheet.replaceSync(css);
	root.setAttribute(LIGHT_SCHEME_ATTRIBUTE, "light");
	try {
		window.localStorage.setItem(APP_SCHEME_CACHE_KEY, css);
	} catch {
		// the next first paint waits for the page
	}
}

let lightCss: Promise<string> | null = null;

/** The built light sheet's text, fetched once. */
export function loadLightSchemeCss(): Promise<string> {
	lightCss ??= import("./light-scheme.css?url")
		.then(({ default: href }) => fetch(href))
		.then((response) =>
			response.ok ? response.text() : Promise.reject(new Error("no sheet")),
		)
		.catch((error) => {
			lightCss = null;
			throw error;
		});
	return lightCss;
}
