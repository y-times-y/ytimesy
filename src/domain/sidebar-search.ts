import { projectDisplayName } from "./projects";
import type { SidebarChat } from "./sidebar-chats";
import { threadLabel } from "./thread-label";

/**
 * The sidebar's chat search: pure ranking over a precomputed lowercase index
 * of each row (title, project, branch), plus body-text hits the desktop app
 * answers from its local index. No React, no I/O: the field and the rows are
 * in project-sidebar.tsx and sidebar-search-field.tsx.
 */

/** Words used from a query; a pasted paragraph stays cheap. */
const MAX_WORDS = 8;

const MARKS = /\p{M}/gu;

/** Lowercase without accents, one output string per input character (so a match maps back). */
function foldChar(char: string) {
	return char.normalize("NFD").replace(MARKS, "").toLowerCase();
}

export function fold(text: string) {
	return foldChar(text);
}

export function queryWords(query: string): string[] {
	return fold(query).split(/\s+/).filter(Boolean).slice(0, MAX_WORDS);
}

/** Whether the text holds every word of the query (case and accents ignored). */
export function matchesWords(text: string, query: string) {
	const words = queryWords(query);
	if (!words.length) return false;
	const folded = fold(text);
	return words.every((word) => folded.includes(word));
}

export type SearchRowInput = {
	readonly chat: SidebarChat;
	readonly project: { readonly name?: string; readonly fullName: string };
};

/** One row's search text, folded once when the list changes, not per keystroke. */
export type SearchDoc = {
	readonly id: string;
	readonly title: string;
	readonly project: string;
	readonly ref: string;
};

export function buildSearchDocs(rows: readonly SearchRowInput[]): SearchDoc[] {
	return rows.map(({ chat, project }) => {
		const name = projectDisplayName({
			name: project.name ?? "",
			fullName: project.fullName,
		});
		return {
			id: chat.id,
			title: fold(chat.title),
			project: fold(`${name} ${project.fullName}`),
			ref: fold(
				[
					chat.workingBranch ?? chat.selectedBranch ?? "",
					chat.threadNumber == null ? "" : threadLabel(name, chat),
				].join(" "),
			),
		};
	});
}

export type BodyHit = {
	readonly snippet: string;
	/** The item's place in the chat. */
	readonly position: number;
};

export type SearchField = "title" | "project" | "ref" | "body";

export type SearchMatch = {
	readonly id: string;
	readonly field: SearchField;
	readonly snippet?: string;
	readonly position?: number;
};

const wordStarts = (text: string, word: string) => {
	for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1))
		if (at === 0 || /[^\p{L}\p{N}]/u.test(text[at - 1] ?? "")) return true;
	return false;
};

/**
 * Matching rows, best first. Every word must be found: in the title (a prefix
 * of the whole title, then words that start a title word), then anywhere in
 * title, project or branch, then in the chat's body (a hit from the desktop
 * app's index). Equal ranks keep the order the rows came in (newest first).
 */
export function rankSidebarSearch(
	docs: readonly SearchDoc[],
	query: string,
	body: ReadonlyMap<string, BodyHit> = new Map(),
): SearchMatch[] {
	const words = queryWords(query);
	if (!words.length) return [];
	const whole = words.join(" ");
	const ranked: { match: SearchMatch; tier: number; index: number }[] = [];
	docs.forEach((doc, index) => {
		let tier = -1;
		let field: SearchField = "title";
		if (doc.title.startsWith(whole)) tier = 0;
		else if (words.every((word) => wordStarts(doc.title, word))) tier = 1;
		else {
			const all = `${doc.title} ${doc.project} ${doc.ref}`;
			if (words.every((word) => all.includes(word))) {
				const inTitle = words.every((word) => doc.title.includes(word));
				tier = inTitle ? 2 : 3;
				field = inTitle
					? "title"
					: words.every((word) => `${doc.project}`.includes(word))
						? "project"
						: words.every((word) => doc.ref.includes(word))
							? "ref"
							: words.some((word) => doc.project.includes(word))
								? "project"
								: "ref";
			}
		}
		if (tier >= 0) {
			ranked.push({ match: { id: doc.id, field }, tier, index });
			return;
		}
		const hit = body.get(doc.id);
		if (hit)
			ranked.push({
				match: {
					id: doc.id,
					field: "body",
					snippet: hit.snippet,
					position: hit.position,
				},
				tier: 4,
				index,
			});
	});
	return ranked
		.sort((a, b) => a.tier - b.tier || a.index - b.index)
		.map(({ match }) => match);
}

export type HighlightPart = { readonly text: string; readonly hit: boolean };

/** The text cut into plain and matched parts: every occurrence of any word, accents and case ignored. */
export function highlightParts(
	text: string,
	words: readonly string[],
): HighlightPart[] {
	if (!words.length || !text) return [{ text, hit: false }];
	// A folded copy with a map back to the original, so accents never shift a mark.
	let folded = "";
	const origin: number[] = [];
	let at = 0;
	for (const char of text) {
		const piece = foldChar(char);
		for (let i = 0; i < piece.length; i++) origin.push(at);
		folded += piece;
		at += char.length;
	}
	origin.push(at);
	const marked: [number, number][] = [];
	for (const word of words) {
		if (!word) continue;
		for (
			let found = folded.indexOf(word);
			found !== -1;
			found = folded.indexOf(word, found + word.length)
		)
			marked.push([
				origin[found] ?? 0,
				origin[found + word.length] ?? text.length,
			]);
	}
	if (!marked.length) return [{ text, hit: false }];
	marked.sort((a, b) => a[0] - b[0]);
	const merged: [number, number][] = [];
	for (const range of marked) {
		const last = merged[merged.length - 1];
		if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
		else merged.push([range[0], range[1]]);
	}
	const parts: HighlightPart[] = [];
	let cursor = 0;
	for (const [from, to] of merged) {
		if (from > cursor)
			parts.push({ text: text.slice(cursor, from), hit: false });
		parts.push({ text: text.slice(from, to), hit: true });
		cursor = to;
	}
	if (cursor < text.length)
		parts.push({ text: text.slice(cursor), hit: false });
	return parts;
}

/** The polite live-region line: short, no punctuation beyond a comma. */
export function searchStatusLine(count: number, indexing: boolean) {
	if (count === 0) return indexing ? "No chats match yet" : "No chats match";
	const base = `${count} ${count === 1 ? "chat" : "chats"}`;
	return indexing ? `${base}, indexing chats` : base;
}
