import remend from "remend";
import { parseMarkdownIntoBlocks } from "streamdown";

/**
 * The blocks that stay open. A list goes on after the gap below it ("2" is a
 * paragraph until its dot arrives), so what looks finished may not be.
 */
const OPEN_BLOCKS = 4;
const FENCE = /^ {0,3}(```|~~~)/;

export type StreamingBlocks = {
	readonly split: (text: string) => string[];
	/** How many blocks the text had last. */
	readonly count: () => number;
};

/**
 * Splits a streaming reply into its blocks for Streamdown, reading only what
 * can still change. Streamdown itself repairs and splits the whole reply for
 * every word that shows (60 times a second), so a long reply filled the
 * window's memory with garbage. Here the blocks above the last few are kept as
 * they are, and half-written Markdown is repaired only below them.
 */
export function createStreamingBlocks(): StreamingBlocks {
	let settled = "";
	let settledBlocks: readonly string[] = [];
	let count = 0;
	const split = (text: string) => {
		// Footnotes tie the whole reply together: it is one block then.
		if (!text.startsWith(settled) || text.includes("[^")) {
			settled = "";
			settledBlocks = [];
		}
		const rest = text.slice(settled.length);
		const written = parseMarkdownIntoBlocks(rest);
		// An open code block has nothing to repair, however long it gets; like the
		// repair, it leaves out the space before the next word.
		const inCode = FENCE.test(written.at(-1) ?? "");
		const open = !inCode
			? parseMarkdownIntoBlocks(remend(rest))
			: /[^ ] $/.test(rest.slice(-2))
				? [...written.slice(0, -1), (written.at(-1) ?? "").slice(0, -1)]
				: written;
		const blocks = [...settledBlocks, ...open];
		const closed = open.slice(0, -OPEN_BLOCKS);
		const closedText = closed.join("");
		// Kept only when neither the repair nor the splitter changed it.
		if (closedText && rest.startsWith(closedText)) {
			settled += closedText;
			settledBlocks = [...settledBlocks, ...closed];
		}
		count = blocks.length;
		return blocks;
	};
	return { split, count: () => count };
}
