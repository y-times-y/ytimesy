import { Platform, type TextStyle } from "react-native";

/**
 * The product has one look, and it is dark: these are the web app's own
 * values (src/styles.css), so the phone reads as the same product.
 */
export const color = {
	background: "#0A0A0A",
	surface: "#141414",
	raised: "#1C1C1C",
	bubble: "#262626",
	code: "#121212",
	text: "#EDEDED",
	strong: "#F7F7F7",
	secondary: "#ABABAB",
	muted: "#858585",
	faint: "#5C5C5C",
	line: "rgba(255,255,255,0.08)",
	press: "rgba(255,255,255,0.06)",
	selected: "rgba(255,255,255,0.10)",
	primary: "#ECECEC",
	onPrimary: "#151515",
	link: "#9AC2FF",
	attention: "#3B82F6",
	success: "#4ADE80",
	failure: "#F87171",
	pending: "#D9B45A",
	merged: "#A78BFA",
	addedLine: "rgba(74,222,128,0.10)",
	removedLine: "rgba(248,113,113,0.10)",
	added: "#86E3A6",
	removed: "#F4A1A1",
	errorLine: "#3D2A2A",
	errorSurface: "#1A1212",
	errorText: "#D7C4C4",
} as const;

/** The web app's code theme (src/features/sessions/code-theme.ts), by role. */
export const code = {
	plain: "#F8F8F2",
	comment: "#6B6660",
	string: "#B8E986",
	number: "#FFB38A",
	keyword: "#FF6F7D",
	type: "#6CB6FF",
	call: "#FFCC4D",
	/** A name inside a sentence: apart from the words, quieter than a link. */
	inline: "#E8C9A0",
} as const;

export const space = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 } as const;
export const radius = { sm: 8, md: 12, lg: 16, bubble: 20 } as const;

export const mono = Platform.select({ ios: "Menlo", default: "monospace" });

/** The type scale. Sizes follow the system's text size setting. */
export const type = {
	title: { fontSize: 20, lineHeight: 26, fontWeight: "600" },
	body: { fontSize: 16, lineHeight: 24 },
	row: { fontSize: 16, lineHeight: 21 },
	label: { fontSize: 15, lineHeight: 20 },
	small: { fontSize: 13, lineHeight: 18 },
	tiny: { fontSize: 12, lineHeight: 16 },
	code: { fontSize: 13, lineHeight: 19, fontFamily: mono },
} as const satisfies Record<string, TextStyle>;
