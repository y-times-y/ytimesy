import { useEffect, useMemo, useState } from "react";
import {
	type ContrastRow,
	type ThemeColors,
	themeContrastReport,
} from "#/domain/theme-contrast";
import { useCustomizationOn } from "./customization-flag";
import { safeModeOf, useCustomizations } from "./customizations-store";
import { onThemeChanged } from "./frame-theme";
import { useAllMods } from "./mod-host";
import { resolveColor, resolvedTokenColor } from "./resolve-color";

/** The theme's main colours as the page draws them now. */
function pageColors(): ThemeColors | null {
	const root = document.documentElement;
	const style = getComputedStyle(root);
	const colors = {
		text: resolveColor(style.color),
		bg: resolveColor(style.backgroundColor),
		muted: resolvedTokenColor("--text-muted"),
		accent: resolvedTokenColor("--accent-blue"),
		surface: resolvedTokenColor("--surface"),
	};
	if (!Object.values(colors).every(Boolean)) return null;
	const base = resolvedTokenColor("--app-canvas");
	return { ...(colors as ThemeColors), ...(base ? { base } : {}) };
}

/**
 * The parts of the running theme that fall below WCAG AA, as the page draws
 * them now. Empty while no theme runs or when it reads well.
 */
export function useLowContrast(): readonly ContrastRow[] {
	const on = useCustomizationOn();
	const current = useCustomizations();
	const mods = useAllMods();
	const off =
		current.source === "desktop"
			? (current.snapshot.off ?? [])
			: current.source === "account"
				? (current.account.off ?? [])
				: [];
	const themed =
		!safeModeOf(current).on &&
		mods.some(
			(mod) =>
				mod.ok &&
				!off.includes(mod.folder) &&
				mod.manifest.slots.some((slot) => slot.type === "theme"),
		);
	const [version, setVersion] = useState(0);
	useEffect(() => onThemeChanged(() => setVersion((value) => value + 1)), []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: version stands for a new look on the page.
	const colors = useMemo(
		() => (on && themed ? pageColors() : null),
		[on, themed, version],
	);
	return useMemo(
		() => (colors ? themeContrastReport(colors).filter((row) => !row.ok) : []),
		[colors],
	);
}
