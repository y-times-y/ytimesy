import { byRecency, type MemoryProject } from "../memory-layout";
import { keywordScores } from "../memory-ranking";
import {
	ALWAYS_SCOPE,
	isRetired,
	type MemoryFiles,
	type MemoryLine,
	memoryQueryText,
	SCOPE_KEY,
} from "../memory-repo";
import { scopedLines } from "./scope";

/**
 * The index as the prompt carries it: every live line of this chat's scope as
 * text plus its added date, grouped by topic file. With no embedding and no
 * model call this is how recall works on a computer: the agent sees all of it
 * (research note memory-recall-keyword-only-2026-12-06.md: a whole index of
 * up to about 300 lines is 2 to 4k tokens), so no request wording can miss a
 * line. Over budget it falls back to the lines the keyword ranker puts
 * nearest the request, plus the always-on rules.
 */
export type IndexBudget = {
	/** Lines shown in full before the fallback. */
	maxLines: number;
	maxChars: number;
	/** Lines the fallback shows besides the rules. */
	fallbackLines: number;
};
export const DEFAULT_INDEX_BUDGET: IndexBudget = {
	maxLines: 300,
	maxChars: 24_000,
	fallbackLines: 40,
};
const RULES_LIMIT = 5;

export type IndexView = {
	/** `all`: every live line; `ranked`: the fallback over budget; `empty`: nothing to show. */
	mode: "all" | "ranked" | "empty";
	text: string;
	/** Lines in the text. */
	shown: number;
	/** Live lines in this chat's scope. */
	total: number;
};

const isRule = (entry: Pick<MemoryLine, "meta">) =>
	entry.meta[SCOPE_KEY]?.toLowerCase() === ALWAYS_SCOPE;

/** One line as shown: its text and added date (and `always` for a rule), no source or other metadata. */
export function indexLine(entry: Pick<MemoryLine, "text" | "meta">) {
	const notes = [
		...(isRule(entry) ? ["always"] : []),
		...(entry.meta.added ? [`added ${entry.meta.added}`] : []),
	];
	return `- ${entry.text}${notes.length ? ` (${notes.join("; ")})` : ""}`;
}

function grouped(lines: readonly MemoryLine[]) {
	const byPath = new Map<string, MemoryLine[]>();
	for (const entry of lines) {
		const list = byPath.get(entry.path) ?? [];
		list.push(entry);
		byPath.set(entry.path, list);
	}
	return [...byPath.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(
			([path, entries]) =>
				`## ${path.replace(/\.md$/, "")}\n${entries
					.sort((a, b) => a.line - b.line)
					.map(indexLine)
					.join("\n")}`,
		)
		.join("\n\n");
}

export function renderIndexView(input: {
	files: MemoryFiles;
	project: MemoryProject | null;
	today: string;
	/** The request's text, for the over-budget fallback; null when it has no usable words. */
	query: string | null;
	budget?: Partial<IndexBudget>;
}): IndexView {
	const budget = { ...DEFAULT_INDEX_BUDGET, ...input.budget };
	const live = scopedLines({ files: input.files }, input.project).filter(
		(entry) => !isRetired(entry.meta, input.today),
	);
	if (!live.length) return { mode: "empty", text: "", shown: 0, total: 0 };
	const everything = grouped(live);
	if (live.length <= budget.maxLines && everything.length <= budget.maxChars)
		return {
			mode: "all",
			text: everything,
			shown: live.length,
			total: live.length,
		};
	const query = input.query ? memoryQueryText(input.query) : null;
	const scores = query
		? keywordScores(live, query)
		: new Map<MemoryLine, number>();
	const rules = live.filter(isRule).sort(byRecency).slice(0, RULES_LIMIT);
	const nearest = live
		.filter((entry) => !rules.includes(entry))
		.map((entry) => ({ entry, score: scores.get(entry) ?? 0 }))
		.filter(({ score }) => score > 0)
		.sort((a, b) => b.score - a.score || byRecency(a.entry, b.entry))
		.map(({ entry }) => entry);
	const chosen = [
		...rules,
		...(nearest.length
			? nearest
			: live.filter((entry) => !rules.includes(entry)).sort(byRecency)
		).slice(0, budget.fallbackLines),
	];
	const text = `${grouped(chosen)}\n\n(${live.length} notes are saved; these ${chosen.length} are the ones ${nearest.length ? "closest to this message" : "newest"}. Use search_memory to find the rest.)`;
	return { mode: "ranked", text, shown: chosen.length, total: live.length };
}
