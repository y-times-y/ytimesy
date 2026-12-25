/**
 * Colours for code: strings, comments, numbers, keywords, types and calls, in
 * one pass over the text. Enough to read code by, for any language, without
 * shipping a grammar for each to the phone.
 */
export type CodeTone =
	| "plain"
	| "comment"
	| "string"
	| "number"
	| "keyword"
	| "type"
	| "call";
export type CodePart = { readonly text: string; readonly tone: CodeTone };

const words = (list: string) => new Set(list.split(/\s+/));

const KEYWORDS = words(
	`abstract and as async await break case catch continue default defer del do elif else export extends
	final finally for from go goto guard if implements import in instanceof is lambda loop match mod mut
	namespace new not of or override package pass private protected pub public raise readonly return static
	super switch throw try typeof unless until use val void when where while with yield then fi done esac
	SELECT FROM WHERE INSERT UPDATE DELETE INTO VALUES JOIN LEFT INNER ON AND OR NOT AS SET
	CREATE TABLE ALTER DROP INDEX ORDER BY GROUP HAVING LIMIT`,
);
/** What declares something, and the types built into the common languages. */
const TYPES = words(
	`class const def enum fn func function impl interface let struct trait type var
	any bigint bool boolean byte char double float i32 i64 int long never number object str string u8 u32 u64
	unknown usize`,
);
const CONSTANTS = words(
	"true false null undefined nil None True False NaN NULL",
);
/** A type or a component by its name: `Order`, not `MAX_SIZE`. */
const TYPE_NAME = /^[A-Z][A-Za-z\d]*[a-z][A-Za-z\d]*$/;

const SHELL = /^(?:sh|bash|zsh|shell|console|command)$/i;
/** Nothing before it on its line, or a pipe: a shell's command name. */
const STARTS_COMMAND = /(?:^|[\n|;&(])\s*$/;

/** Languages where `#` starts a comment; elsewhere it can be a colour or a private field. */
const HASH_COMMENTS =
	/^(?:py|python|rb|ruby|sh|bash|zsh|shell|console|command|yaml|yml|toml|dockerfile|make|makefile|r|perl|elixir|ex)$/i;
const DASH_COMMENTS = /^(?:sql|lua|haskell|hs)$/i;
/** Text that is not code keeps one colour. */
const NOT_CODE =
	/^(?:|text|txt|plain|plaintext|output|input|log|md|markdown|diff|patch|exit \d+)$/i;

/** A longer block would cost more to colour than colour is worth. */
const MOST_CHARACTERS = 20_000;

function wordTone(
	word: string,
	text: string,
	at: number,
	language: string,
): CodeTone {
	// `order.type` is a name, whatever the word means elsewhere.
	const member = text[at - 1] === "." && text[at - 2] !== ".";
	if (!member && KEYWORDS.has(word)) return "keyword";
	if (SHELL.test(language))
		return STARTS_COMMAND.test(text.slice(Math.max(0, at - 40), at))
			? "call"
			: "plain";
	if (!member && TYPES.has(word)) return "type";
	if (text[at + word.length] === "(") return "call";
	return TYPE_NAME.test(word) ? "type" : "plain";
}

export function highlight(text: string, language = ""): readonly CodePart[] {
	if (NOT_CODE.test(language) || text.length > MOST_CHARACTERS)
		return [{ text, tone: "plain" }];
	const comments = [
		String.raw`\/\*[\s\S]*?(?:\*\/|$)`,
		...(HASH_COMMENTS.test(language)
			? [String.raw`#[^\n]*`]
			: DASH_COMMENTS.test(language)
				? [String.raw`--[^\n]*`]
				: [String.raw`\/\/[^\n]*`]),
	].join("|");
	// Numbered groups: the phone's own engine answers without the named ones.
	const scan = new RegExp(
		[
			`(${comments})`,
			"(\"(?:\\\\.|[^\"\\\\\\n])*\"?|'(?:\\\\.|[^'\\\\\\n])*'?|`(?:\\\\.|[^`\\\\])*`?)",
			String.raw`(\b\d[\w.]*)`,
			String.raw`([A-Za-z_$][\w$]*)`,
		].join("|"),
		"g",
	);
	const parts: { text: string; tone: CodeTone }[] = [];
	const add = (piece: string, tone: CodeTone) => {
		const last = parts.at(-1);
		if (last?.tone === tone) last.text += piece;
		else if (piece) parts.push({ text: piece, tone });
	};
	let end = 0;
	for (const found of text.matchAll(scan)) {
		add(text.slice(end, found.index), "plain");
		const [, comment, string, number, word = ""] = found;
		const tone: CodeTone = comment
			? "comment"
			: string
				? "string"
				: number || CONSTANTS.has(word)
					? "number"
					: wordTone(word, text, found.index, language);
		add(found[0], tone);
		end = found.index + found[0].length;
	}
	add(text.slice(end), "plain");
	return parts;
}
