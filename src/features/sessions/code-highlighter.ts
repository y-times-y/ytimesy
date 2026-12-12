import {
	createCodePlugin,
	type HighlightOptions,
	type HighlightResult,
} from "@streamdown/code";
import { ytimesyCodeTheme } from "./code-theme";

/** The app is dark; the light theme only answers Streamdown's light slot. */
const shiki = createCodePlugin({
	themes: ["github-light", ytimesyCodeTheme],
});

/** The text a highlight result draws, line by line. */
function drawnText(result: HighlightResult) {
	return result.tokens
		.map((line) => line.map((token) => token.content).join(""))
		.join("\n");
}

/** What the code reads as once split into lines (Windows line endings included). */
const asLines = (code: string) => code.split(/\r?\n/).join("\n");

const drawsCode = (result: HighlightResult, code: string) =>
	drawnText(result) === asLines(code);

/**
 * The code highlighter for chat code blocks and diffs. The library caches a
 * result under the code's length and its first and last 100 characters only,
 * so two texts that differ only in the middle (a one-line edit of a file)
 * share an entry, and the second is drawn with the first one's text: a diff
 * once showed the deleted line's text on the added line. A result that does
 * not draw the code asked for is asked again with one more empty line (a key
 * of its own), and that line is dropped; if that still does not match, no
 * colours are given and the code shows plain, never another text.
 */
export const codeHighlighter: typeof shiki = {
	...shiki,
	highlight(
		options: HighlightOptions,
		receive?: (result: HighlightResult) => void,
	) {
		const { code } = options;
		const own = (result: HighlightResult) =>
			drawsCode(result, code) ? result : null;
		const retry = (): HighlightResult | null => {
			const trimmed = (result: HighlightResult): HighlightResult | null =>
				own({ ...result, tokens: result.tokens.slice(0, -1) });
			const ready = shiki.highlight(
				{ ...options, code: `${code}\n` },
				(result) => {
					const fixed = trimmed(result);
					if (fixed) receive?.(fixed);
				},
			);
			return ready ? trimmed(ready) : null;
		};
		const ready = shiki.highlight(options, (result) => {
			if (own(result)) receive?.(result);
			else {
				const fixed = retry();
				if (fixed) receive?.(fixed);
			}
		});
		if (!ready) return null;
		return own(ready) ?? retry();
	},
};
