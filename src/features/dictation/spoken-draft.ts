export type DraftAround = { readonly before: string; readonly after: string };

export function splitDraftAt(draft: string, caret: number): DraftAround {
	const at = Math.min(Math.max(caret, 0), draft.length);
	return { before: draft.slice(0, at), after: draft.slice(at) };
}

export function draftWithSpoken(
	{ before, after }: DraftAround,
	spoken: string,
): { readonly text: string; readonly caret: number } {
	if (!spoken) return { text: before + after, caret: before.length };
	const lead = before && !/\s$/.test(before) ? " " : "";
	const trail = after && !/^\s/.test(after) ? " " : "";
	const upToCaret = before + lead + spoken;
	return { text: upToCaret + trail + after, caret: upToCaret.length };
}
