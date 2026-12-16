import { customizationOnPage } from "../mods/customization-on";
import { resolvedTokenColor } from "../mods/resolve-color";

/** How the Terminal tab looks, on the web (a cloud machine) and in the desktop app (this computer). */
export const TERMINAL_OPTIONS = {
	convertEol: true,
	cursorBlink: true,
	fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
	fontSize: 13,
	theme: {
		background: "#111111",
		foreground: "#e8e8e8",
		cursor: "#eeeeee",
		selectionBackground: "#3d3d3d",
	},
} as const;

/** The 16 terminal colours a theme may set (ui-regions.ts), in the terminal's order. */
const ANSI = [
	["black", "--app-ansi-0"],
	["red", "--app-ansi-1"],
	["green", "--app-ansi-2"],
	["yellow", "--app-ansi-3"],
	["blue", "--app-ansi-4"],
	["magenta", "--app-ansi-5"],
	["cyan", "--app-ansi-6"],
	["white", "--app-ansi-7"],
	["brightBlack", "--app-ansi-8"],
	["brightRed", "--app-ansi-9"],
	["brightGreen", "--app-ansi-10"],
	["brightYellow", "--app-ansi-11"],
	["brightBlue", "--app-ansi-12"],
	["brightMagenta", "--app-ansi-13"],
	["brightCyan", "--app-ansi-14"],
	["brightWhite", "--app-ansi-15"],
] as const;

type TerminalTheme = Record<string, string>;

/**
 * The terminal's colours when it opens: the built-in ones, with whatever the
 * theme sets (--app-terminal-bg, --app-terminal-text, --app-ansi-0..15) over
 * them while customization is on. The terminal needs plain colours, so each
 * token is resolved first.
 */
export function terminalTheme(
	read: (token: string) => string | null = resolvedTokenColor,
): TerminalTheme {
	const theme: TerminalTheme = { ...TERMINAL_OPTIONS.theme };
	if (!customizationOnPage()) return theme;
	const background = read("--app-terminal-bg");
	const foreground = read("--app-terminal-text");
	if (background) theme.background = background;
	if (foreground) {
		theme.foreground = foreground;
		theme.cursor = foreground;
	}
	for (const [name, token] of ANSI) {
		const color = read(token);
		if (color) theme[name] = color;
	}
	return theme;
}
