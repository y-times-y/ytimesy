/** Web addresses in a terminal's output, with where they sit on screen (also across a wrapped line). */

export type TerminalLink = {
	readonly url: string;
	/** 1-based cell positions, as xterm's link ranges use them. */
	readonly start: { x: number; y: number };
	readonly end: { x: number; y: number };
};

const ADDRESS = /https?:\/\/[^\s<>"'`]+/g;
/** Punctuation that ends a sentence, not the address. */
const TRAILING = /[.,;:!?)\]}>]+$/;

/**
 * The addresses in one logical line: `text` is its wrapped rows joined (each
 * exactly `cols` cells, the last may be shorter), the first on screen row
 * `firstRow` (1-based).
 */
export function terminalLinksIn(
	text: string,
	cols: number,
	firstRow: number,
): TerminalLink[] {
	const links: TerminalLink[] = [];
	for (const match of text.matchAll(ADDRESS)) {
		const raw = match[0];
		const trimmed = raw.replace(TRAILING, "");
		if (!/^https?:\/\/[^/\s]+/.test(trimmed)) continue;
		const from = match.index ?? 0;
		const last = from + trimmed.length - 1;
		links.push({
			url: trimmed,
			start: { x: (from % cols) + 1, y: firstRow + Math.floor(from / cols) },
			end: { x: (last % cols) + 1, y: firstRow + Math.floor(last / cols) },
		});
	}
	return links;
}

type Line = { isWrapped: boolean; translateToString(trim?: boolean): string };
type Buffer = { getLine(row: number): Line | undefined };

/** The links on screen row `row` (1-based): reads the whole logical line that row belongs to. */
export function terminalLinksAt(
	buffer: Buffer,
	row: number,
	cols: number,
): TerminalLink[] {
	let first = row - 1;
	while (first > 0 && buffer.getLine(first)?.isWrapped) first--;
	let text = "";
	let at = first;
	for (;;) {
		const line = buffer.getLine(at);
		if (!line) break;
		const next = buffer.getLine(at + 1);
		text += line.translateToString(!next?.isWrapped);
		if (!next?.isWrapped) break;
		at++;
	}
	return terminalLinksIn(text, cols, first + 1).filter(
		(link) => link.start.y <= row && row <= link.end.y,
	);
}
