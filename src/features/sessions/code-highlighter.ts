import type {
	CodeHighlighterPlugin,
	HighlightOptions,
	HighlightResult,
	ThemeInput,
} from "@streamdown/code";
import {
	type BundledLanguage,
	bundledLanguages,
	bundledLanguagesInfo,
	createHighlighter,
	type HighlighterGeneric,
} from "shiki";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { ytimesyCodeTheme } from "./code-theme";

/** The app is dark; the light theme only answers Streamdown's light slot. */
const THEMES: [ThemeInput, ThemeInput] = ["github-light", ytimesyCodeTheme];

/**
 * How much code (characters) keeps its colours in memory. Streamdown asks
 * again at every streamed chunk of a code block, so a long chat asks for
 * thousands of texts; @streamdown/code kept every answer for the life of the
 * page (about 6 MiB per streamed 120-line block, 360 MiB after 60). A token
 * costs about 45 bytes per character of code, so this holds about 15 MiB:
 * the blocks on screen and those scrolled past recently. An older one is
 * coloured again when it returns, off the main thread when it is long.
 */
export const HIGHLIGHT_CACHE_CHARS = 300_000;

const engine = createJavaScriptRegexEngine({ forgiving: true });
const languageOfAlias = new Map(
	bundledLanguagesInfo.flatMap((info) =>
		(info.aliases ?? []).map((alias) => [alias, info.id] as const),
	),
);
const isBundled = (language: string): language is BundledLanguage =>
	Object.hasOwn(bundledLanguages, language);
const languageOf = (language: string) => {
	const name = language.trim().toLowerCase();
	return languageOfAlias.get(name) ?? name;
};
const themeName = (theme: ThemeInput) =>
	typeof theme === "string" ? theme : (theme.name ?? "custom");

type Highlighter = HighlighterGeneric<BundledLanguage, string>;
/** One highlighter per language and pair of themes, created once. */
const highlighters = new Map<string, Promise<Highlighter>>();
function highlighterFor(
	language: BundledLanguage | "text",
	themes: [ThemeInput, ThemeInput],
) {
	const key = `${language}\u0000${themeName(themes[0])}\u0000${themeName(themes[1])}`;
	let highlighter = highlighters.get(key);
	if (!highlighter) {
		highlighter = createHighlighter({
			themes,
			langs: language === "text" ? [] : [language],
			engine,
		}) as Promise<Highlighter>;
		highlighters.set(key, highlighter);
	}
	return highlighter;
}

/**
 * Highlight results by their whole text, least recently used first, within
 * a budget of characters. The whole text is the key: the library's key (the
 * length and the first and last 100 characters) gave two texts differing
 * only in the middle one answer, and a diff once showed the deleted line's
 * text on the added line.
 */
export class HighlightCache {
	readonly #results = new Map<string, HighlightResult>();
	readonly #limit: number;
	#chars = 0;

	constructor(limit = HIGHLIGHT_CACHE_CHARS) {
		this.#limit = limit;
	}

	get(key: string) {
		const result = this.#results.get(key);
		if (result) {
			this.#results.delete(key);
			this.#results.set(key, result);
		}
		return result;
	}

	set(key: string, result: HighlightResult) {
		if (this.#results.has(key)) this.#chars -= key.length;
		this.#results.delete(key);
		this.#results.set(key, result);
		this.#chars += key.length;
		for (const [oldest] of this.#results) {
			// The newest result stays, however long.
			if (this.#chars <= this.#limit || oldest === key) break;
			this.#results.delete(oldest);
			this.#chars -= oldest.length;
		}
	}

	/** Characters of code whose results are kept. */
	get chars() {
		return this.#chars;
	}

	get size() {
		return this.#results.size;
	}
}

const results = new HighlightCache();
/** Callers waiting for a text being highlighted, so it is worked out once. */
const waiting = new Map<string, Set<(result: HighlightResult) => void>>();

/**
 * The code highlighter for chat code blocks and diffs: Shiki, as
 * @streamdown/code runs it, with a bounded cache (see HIGHLIGHT_CACHE_CHARS).
 * The first ask for a text answers null and calls `receive` when it is ready.
 */
export const codeHighlighter: CodeHighlighterPlugin = {
	name: "shiki",
	type: "code-highlighter",
	supportsLanguage: (language) => isBundled(languageOf(language)),
	getSupportedLanguages: () =>
		Object.keys(bundledLanguages) as BundledLanguage[],
	getThemes: () => THEMES,
	highlight({ code, language, themes }: HighlightOptions, receive) {
		const resolved = languageOf(language);
		const names = [themeName(themes[0]), themeName(themes[1])] as const;
		const key = `${resolved}\u0000${names[0]}\u0000${names[1]}\u0000${code}`;
		const ready = results.get(key);
		if (ready) return ready;
		const callers = waiting.get(key);
		if (callers) {
			if (receive) callers.add(receive);
			return null;
		}
		waiting.set(key, new Set(receive ? [receive] : []));
		highlighterFor(isBundled(resolved) ? resolved : "text", themes)
			.then((highlighter) => {
				const result = highlighter.codeToTokens(code, {
					lang: highlighter.getLoadedLanguages().includes(resolved)
						? (resolved as BundledLanguage)
						: "text",
					themes: { light: names[0], dark: names[1] },
				});
				results.set(key, result);
				const done = waiting.get(key);
				waiting.delete(key);
				for (const callback of done ?? []) callback(result);
			})
			.catch((error: unknown) => {
				waiting.delete(key);
				console.error("[code highlighter] Failed to highlight code:", error);
			});
		return null;
	},
};
