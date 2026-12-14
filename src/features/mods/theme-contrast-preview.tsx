import { TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
	THEME_CONTRAST_PAIRS,
	type ThemeColors,
	themeContrastReport,
} from "#/domain/theme-contrast";
import { useCustomizationOnPage } from "./customization-on";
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
	return Object.values(colors).every(Boolean) ? (colors as ThemeColors) : null;
}

function swatch(colors: ThemeColors, id: string) {
	const pair = THEME_CONTRAST_PAIRS.find((candidate) => candidate.id === id);
	return pair
		? { color: colors[pair.fg], background: colors[pair.bg] }
		: undefined;
}

/**
 * Settings, Mods: how readable the running theme is, against WCAG AA.
 * Shown while a theme mod runs.
 */
export function ThemeContrastPreview() {
	const on = useCustomizationOnPage();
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
	if (!colors) return null;
	const rows = themeContrastReport(colors);
	if (!rows.length) return null;
	const low = rows.filter((row) => !row.ok).length;
	return (
		<div className="settings-group mods-contrast" data-mods="contrast">
			<div className="settings-row">
				<div className="settings-row-text">
					<span className="settings-row-title">Contrast</span>
					<span
						className="settings-row-meta"
						title="Text needs 4.5:1 and the accent 3:1 to meet WCAG AA."
					>
						{low ? `${low} below AA` : "Meets AA"}
					</span>
				</div>
			</div>
			<ul className="mods-contrast-rows">
				{rows.map((row) => (
					<li
						key={row.id}
						className="mods-contrast-row"
						data-contrast={row.ok ? "ok" : "low"}
						data-contrast-pair={row.id}
					>
						<span
							className="mods-contrast-swatch"
							aria-hidden="true"
							style={swatch(colors, row.id)}
						>
							Aa
						</span>
						<span className="mods-contrast-label">{row.label}</span>
						<span className="mods-contrast-ratio">
							{row.ratio.toFixed(1)}:1
						</span>
						{row.ok ? null : (
							<span
								className="mods-contrast-low"
								title={`Needs ${row.needs}:1`}
							>
								<TriangleAlert
									size={13}
									strokeWidth={1.75}
									aria-hidden="true"
								/>
								Below AA
							</span>
						)}
					</li>
				))}
			</ul>
		</div>
	);
}
