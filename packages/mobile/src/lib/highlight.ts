/**
 * Colours for code in a reply: strings, comments, numbers and keywords, in
 * one pass over the text. Enough to read code by, for any language, without
 * shipping a grammar for each to the phone.
 */
export type CodeTone =
	| "plain"
	| "comment"
	| "string"
	| "number"
	| "keyword"
	| "call";
export type CodePart = { readonly text: string; readonly tone: CodeTone };

const KEYWORDS = new Set(
	`abstract and as async await break case catch class const continue def default defer del do elif else
	enum except export extends false False final finally fn for from func function go guard if impl implements
	import in instanceof interface is lambda let match mod mut namespace new nil None not null of or override
	package pass private protected pub public raise readonly return self static struct super switch this throw
	trait true True try type typeof undefined unless until use val var void where while with yield
	then fi done esac echo SELECT FROM WHERE INSERT UPDATE DELETE INTO VALUES JOIN ON AND OR NOT NULL
	CREATE TABLE ALTER ORDER BY GROUP LIMIT`.split(/\s+/),
);

/** Languages where `#` starts a comment; elsewhere it can be a colour or a private field. */
const HASH_COMMENTS =
	/^(?:py|python|rb|ruby|sh|bash|zsh|shell|console|yaml|yml|toml|dockerfile|make|makefile|r|perl|elixir|ex)$/i;
const DASH_COMMENTS = /^(?:sql|lua|haskell|hs)$/i;
/** Text that is not code keeps one colour. */
const NOT_CODE =
	/^(?:|text|txt|plain|plaintext|output|command|input|log|md|markdown|diff|patch|exit \d+)$/i;

/** A longer block would cost more to colour than colour is worth. */
const MOST_CHARACTERS = 20_000;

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
	const scan = new RegExp(
		[
			`(?<comment>${comments})`,
			"(?<string>\"(?:\\\\.|[^\"\\\\\\n])*\"?|'(?:\\\\.|[^'\\\\\\n])*'?|`(?:\\\\.|[^`\\\\])*`?)",
			String.raw`(?<number>\b\d[\w.]*)`,
			String.raw`(?<word>[A-Za-z_$][\w$]*)`,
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
		const { comment, string, number, word } = found.groups ?? {};
		const tone: CodeTone = comment
			? "comment"
			: string
				? "string"
				: number
					? "number"
					: word && KEYWORDS.has(word)
						? "keyword"
						: word && text[found.index + word.length] === "("
							? "call"
							: "plain";
		add(found[0], tone);
		end = found.index + found[0].length;
	}
	add(text.slice(end), "plain");
	return parts;
}
