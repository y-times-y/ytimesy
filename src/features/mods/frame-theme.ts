import { useEffect, useState } from "react";
import { cleanFrameTheme, type FrameTheme } from "#/domain/frame-theme";
import { LIGHT_SCHEME_ATTRIBUTE } from "#/domain/light-scheme";
import { customizationOnPage } from "./customization-on";
import { resolveColor, resolvedTokenColor } from "./resolve-color";

/**
 * The person's theme for mod frames (domain/frame-theme.ts): read from the
 * page as it is drawn, given to a frame when it is made and sent again to
 * every frame whenever the theme changes. Nothing while customization is
 * off (frames keep their built-in look).
 */
export function readFrameTheme(): FrameTheme | undefined {
	if (!customizationOnPage()) return undefined;
	const root = document.documentElement;
	const style = getComputedStyle(root);
	const raw = (name: string) => style.getPropertyValue(name).trim();
	const tokens: Record<string, string> = {};
	const set = (name: string, value: string | null) => {
		if (value) tokens[name] = value;
	};
	set("--app-bg", resolveColor(style.backgroundColor));
	set("--app-text", resolveColor(style.color));
	set("--app-text-muted", resolvedTokenColor("--text-muted"));
	set("--app-accent", resolvedTokenColor("--accent-blue"));
	set("--app-surface", resolvedTokenColor("--surface"));
	set("--app-border", resolvedTokenColor("--border"));
	set("--app-font", style.fontFamily);
	set("--app-font-mono", raw("--font-mono"));
	set("--app-radius", raw("--list-row-radius"));
	for (const name of ["--app-canvas", "--app-ink"])
		set(name, raw(name) ? resolvedTokenColor(name) : null);
	return cleanFrameTheme({
		scheme:
			root.getAttribute(LIGHT_SCHEME_ATTRIBUTE) === "light" ? "light" : "dark",
		tokens,
	});
}

const listeners = new Set<() => void>();

/** The page's theme changed (the customizations host applied new styles). */
export function themeChanged() {
	for (const listener of listeners) listener();
}

/** Calls back after each theme change; returns the removal. */
export function onThemeChanged(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** Sends the theme to a frame now and on every change; the frame's first theme is in its document. */
export function useFrameTheme(
	frame: () => Window | null | undefined,
	loaded: boolean,
) {
	const [initial] = useState(readFrameTheme);
	useEffect(() => {
		const send = () => {
			const theme = readFrameTheme();
			if (theme)
				frame()?.postMessage({ ytimesyMod: 1, type: "theme", ...theme }, "*");
		};
		if (loaded) send();
		listeners.add(send);
		return () => {
			listeners.delete(send);
		};
	}, [frame, loaded]);
	return initial;
}
