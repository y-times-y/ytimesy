import type { HighlightResult } from "@streamdown/code";

/**
 * The code theme's colours as public tokens (ui-regions.ts): with
 * customization on, each colour of the built-in code theme (code-theme.ts) is
 * drawn as `var(--app-code-<role>, <its colour>)`, so a theme recolours code
 * by role and an unset token keeps the built-in colour. Only the dark slot
 * the app uses is mapped; the light slot is never shown.
 */
const ROLES: Readonly<Record<string, string>> = {
	"#ff6f7d": "--app-code-keyword",
	"#ffcc4d": "--app-code-function",
	"#6cb6ff": "--app-code-type",
	"#b8e986": "--app-code-string",
	"#ffb38a": "--app-code-number",
	"#ff9f6b": "--app-code-variable",
	"#6b6660": "--app-code-comment",
	"#ffffff": "--app-code-text",
	"#f8f8f2": "--app-code-text",
	"#f8f8f0": "--app-code-text",
	"#cfcfc2": "--app-code-text",
	"#c8cecc": "--app-code-text",
};

export function codeColor(color: string | undefined): string | undefined {
	if (!color) return color;
	const hex = color.toLowerCase();
	const token = ROLES[hex];
	return token ? `var(${token}, ${hex})` : color;
}

type Token = HighlightResult["tokens"][number][number];

function themedToken(token: Token): Token {
	const dark = token.htmlStyle?.["--shiki-dark"];
	return {
		...token,
		...(token.color ? { color: codeColor(token.color) } : {}),
		...(token.htmlStyle && dark
			? {
					htmlStyle: {
						...token.htmlStyle,
						"--shiki-dark": codeColor(dark) as string,
					},
				}
			: {}),
	};
}

/** A copy of a highlight result with its colours drawn through the tokens. */
export function themedHighlight(result: HighlightResult): HighlightResult {
	return {
		...result,
		tokens: result.tokens.map((line) => line.map(themedToken)),
	};
}

type Highlighter = {
	highlight(
		options: never,
		receive?: (result: HighlightResult) => void,
	): HighlightResult | null;
};

/** The highlighter, answering with themed colours. */
export function withThemedColors<H extends Highlighter>(highlighter: H): H {
	return {
		...highlighter,
		highlight(options: never, receive?: (result: HighlightResult) => void) {
			const ready = highlighter.highlight(
				options,
				receive && ((result) => receive(themedHighlight(result))),
			);
			return ready && themedHighlight(ready);
		},
	};
}
