/**
 * A model's name in a reply ("Claude Opus 5.6", "GPT-6.3 Astra", "Grok 4.7"),
 * found by its family and version, so a version released later is known too.
 * A family without a version ("Claude", "Gemini") is a word like any other.
 */

const VERSION = "\\d{1,2}(?:\\.\\d{1,2})?(?![\\d.]*\\d)";
/** Some models write a hyphen that does not break the line. */
const HYPHEN = "[-\\u2010\\u2011]";

const FAMILIES: readonly { readonly maker: string; readonly name: string }[] = [
	{
		maker: "anthropic",
		name: `(?:Claude )?(?:Opus|Sonnet|Haiku|Fable|Mythos) ${VERSION}`,
	},
	{
		maker: "openai",
		name: `GPT${HYPHEN}${VERSION}(?:[ \\u2010\\u2011-](?:Astra|Sol|Terra|Luna)\\b)?`,
	},
	{ maker: "grok", name: `Grok ${VERSION}(?: Beta\\b)?` },
	{
		maker: "google",
		name: `Gemini ${VERSION}(?: (?:Carbon|Neon|Hydrogen|Argon|Flash|Pro)\\b)?`,
	},
	{
		maker: "deepseek",
		name: `DeepSeek V${VERSION}(?: (?:Flash|Pro)\\b)?`,
	},
	{ maker: "moonshotai", name: `Kimi K${VERSION}` },
	{ maker: "qwen", name: `Qwen ${VERSION}(?: Max\\b)?` },
	{ maker: "z-ai", name: `GLM ${VERSION}` },
	{ maker: "meta", name: `Muse (?:Wonder\\b|Spark ${VERSION})` },
];

const MODEL_NAME = new RegExp(
	`(?<![\\w./@-])(?:${FAMILIES.map(({ name }) => `(${name})`).join("|")})(?![\\w/]|-\\w)`,
	"g",
);

export type ModelNameSegment =
	| { readonly kind: "text"; readonly text: string }
	/** `maker` is the logo's name (model-provider-logo.tsx). */
	| { readonly kind: "model"; readonly name: string; readonly maker: string };

/** Prose split around the models it names. */
export function modelNameSegments(text: string): ModelNameSegment[] {
	const segments: ModelNameSegment[] = [];
	let last = 0;
	for (const match of text.matchAll(MODEL_NAME)) {
		const family = FAMILIES[match.slice(1).findIndex(Boolean)];
		if (!family) continue;
		if (match.index > last)
			segments.push({ kind: "text", text: text.slice(last, match.index) });
		segments.push({ kind: "model", name: match[0], maker: family.maker });
		last = match.index + match[0].length;
	}
	if (last < text.length || !segments.length)
		segments.push({ kind: "text", text: text.slice(last) });
	return segments;
}
