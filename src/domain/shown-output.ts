/**
 * How much of a command's output an opened row draws at first. Every line is
 * at least one element (and a coloured one several), so a 1 MB output drawn
 * whole was tens of thousands of elements in one row; the rest is drawn when
 * the reader asks for it.
 */
export const SHOWN_OUTPUT_LINES = 400;
export const SHOWN_OUTPUT_CHARACTERS = 64 * 1024;

export type ShownOutput = {
	/** The part drawn: whole lines. */
	readonly text: string;
	/** Lines not drawn (0: the whole output is). */
	readonly hiddenLines: number;
};

/**
 * The part of `output` an opened row draws: its last lines (where a run ends:
 * its result, its errors), or its first ones (`from: "start"`, where a diff's
 * file headers are), at most SHOWN_OUTPUT_LINES lines and about
 * SHOWN_OUTPUT_CHARACTERS characters (a single longer line is cut).
 */
export function shownOutput(
	output: string,
	from: "start" | "end" = "end",
	maxLines = SHOWN_OUTPUT_LINES,
	maxCharacters = SHOWN_OUTPUT_CHARACTERS,
): ShownOutput {
	if (output.length <= maxCharacters && !hasMoreLines(output, maxLines))
		return { text: output, hiddenLines: 0 };
	let text: string;
	if (from === "end") {
		// Back from the end: the start of the maxLines-th line from the end.
		let at = output.length;
		for (let line = 0; line < maxLines && at > 0; line++)
			at = output.lastIndexOf("\n", at - 1);
		let start = Math.max(0, at + 1);
		if (output.length - start > maxCharacters) {
			const cut = output.length - maxCharacters;
			const nextLine = output.indexOf("\n", cut);
			start = nextLine >= 0 && nextLine < output.length - 1 ? nextLine + 1 : cut;
		}
		text = output.slice(start);
	} else {
		let at = -1;
		for (let line = 0; line < maxLines; line++) {
			const next = output.indexOf("\n", at + 1);
			if (next < 0) {
				at = output.length;
				break;
			}
			at = next;
		}
		let end = Math.min(at, output.length);
		if (end > maxCharacters) {
			const lineEnd = output.lastIndexOf("\n", maxCharacters);
			end = lineEnd > 0 ? lineEnd : maxCharacters;
		}
		text = output.slice(0, end);
	}
	return {
		text,
		hiddenLines: Math.max(1, lineCount(output) - lineCount(text)),
	};
}

function hasMoreLines(text: string, maxLines: number) {
	let at = -1;
	for (let line = 0; line < maxLines; line++) {
		at = text.indexOf("\n", at + 1);
		if (at < 0) return false;
	}
	// maxLines line breaks: more lines only if something follows the last.
	return at < text.length - 1;
}

function lineCount(text: string) {
	if (!text) return 0;
	let count = 1;
	for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1))
		count++;
	// A trailing line break ends the last line; it starts none.
	return text.endsWith("\n") ? count - 1 : count;
}
