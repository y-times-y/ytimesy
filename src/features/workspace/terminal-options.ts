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
