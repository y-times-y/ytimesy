/**
 * A theme mod's CSS goes on the app's own page, so it must not open a way
 * out of the sandbox: nothing in it may load from the network. Embedded
 * files (`url(data:...)`, for example a web font inside the mod) stay; every
 * other address, `@import`, `image-set()` and `src()` is dropped. CSS escapes
 * and comments are read first, so `\75 rl(` or `url/**\/(` cannot hide one.
 */

const COMMENT = /\/\*[\s\S]*?\*\//g;
const ESCAPE = /\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?|\\([^\n0-9a-fA-F])/g;
const IMPORT = /@import\b[^;{}]*(?:;|$)/gim;
const QUOTED_URL = /\burl\(\s*(["'])([\s\S]*?)\1\s*\)/gi;
const BARE_URL = /\burl\(\s*([^"')\s][^)]*?)?\s*\)/gi;
const ADDRESS_FUNCTION =
	/(?:-webkit-)?image-set\([^)]*\)|\bsrc\(\s*["'][^"']*["']\s*\)/gi;

function readEscapes(css: string) {
	return css.replace(ESCAPE, (_, hex?: string, char?: string) => {
		if (char !== undefined) return char;
		const code = Number.parseInt(hex ?? "", 16);
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "�";
	});
}

const embedded = (address: string) => /^data:/i.test(address.trim());

export function sanitizeThemeCss(css: string): string {
	// Escapes are only read when there are any; comments always go.
	const plain = (css.includes("\\") ? readEscapes(css) : css).replace(
		COMMENT,
		"",
	);
	return plain
		.replace(IMPORT, "")
		.replace(ADDRESS_FUNCTION, (call) =>
			/["'](?!data:)[^"']+["']/i.test(call) ? "none" : call,
		)
		.replace(QUOTED_URL, (call, _quote, address: string) =>
			embedded(address) ? call : "none",
		)
		.replace(BARE_URL, (call, address: string | undefined) =>
			address && embedded(address) ? call : "none",
		);
}
