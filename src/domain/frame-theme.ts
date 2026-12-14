/**
 * The app's look as a mod's frame gets it: the scheme and the resolved
 * values of the public tokens (ui-regions.ts), so a mod's page matches the
 * person's theme. Given in the frame's document when it is made, then sent
 * as `{ ytimesyMod: 1, type: "theme", scheme, tokens }` whenever the theme
 * changes (the frame's side is in MOD_SDK_SCRIPT, mod-frame.ts).
 */
export type FrameTheme = {
	readonly scheme: "light" | "dark";
	readonly tokens: Readonly<Record<string, string>>;
};

const NAME = /^--app-[a-z0-9-]{1,40}$/;
/** Plain values only: no way to end the style, add a rule or load anything. */
const VALUE = /^[\w\s#(),.%/'"+-]{1,200}$/;

export function cleanFrameTheme(raw: {
	readonly scheme?: unknown;
	readonly tokens?: unknown;
}): FrameTheme {
	const tokens: Record<string, string> = {};
	const input =
		raw.tokens && typeof raw.tokens === "object"
			? (raw.tokens as Record<string, unknown>)
			: {};
	for (const [name, value] of Object.entries(input))
		if (
			NAME.test(name) &&
			typeof value === "string" &&
			VALUE.test(value) &&
			!/url\s*\(|image-set|src\s*\(/i.test(value)
		)
			tokens[name] = value;
	return { scheme: raw.scheme === "light" ? "light" : "dark", tokens };
}

export function frameThemeStyle(theme: FrameTheme): string {
	const clean = cleanFrameTheme(theme);
	const tokens = Object.entries(clean.tokens)
		.map(([name, value]) => `;${name}:${value}`)
		.join("");
	return `<style id="ytimesy-theme">:root{color-scheme:${clean.scheme}${tokens}}</style>`;
}
