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
const SHORT_INDEX_RULES = 40;

/**
 * Measurement arms of the recall comparison
 * (docs/research/memory-index-vs-grep-2026-12-08.md): how the index is shown.
 * Unset in a product build; the dev measurement hook sets one.
 * - `short`: only the always-on rules and a list of the topic files, so the
 *   agent has to search and read for the rest (a short MEMORY.md).
 * - `fallback`: always the keyword fallback, whatever the size.
 * - `fixed`: exactly the lines chosen elsewhere for the request (e.g. by a ranker).
 */
export type IndexArm =
	| { kind: "short" }
	| { kind: "fallback" }
	| { kind: "fixed"; lines: (query: string | null) => readonly string[] };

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
	arm?: IndexArm;
}): IndexView {
	const budget = {
		...DEFAULT_INDEX_BUDGET,
		...input.budget,
		...(input.arm?.kind === "fallback" ? { maxLines: 0 } : {}),
	};
	const live = scopedLines({ files: input.files }, input.project).filter(
		(entry) => !isRetired(entry.meta, input.today),
	);
	if (!live.length) return { mode: "empty", text: "", shown: 0, total: 0 };
	if (input.arm?.kind === "fixed") {
		const chosen = input.arm.lines(input.query);
		return {
			mode: "ranked",
			text: chosen.map((line) => `- ${line}`).join("\n"),
			shown: chosen.length,
			total: live.length,
		};
	}
	if (input.arm?.kind === "short") {
		const rules = live
			.filter(isRule)
			.sort(byRecency)
			.slice(0, SHORT_INDEX_RULES);
		const counts = new Map<string, number>();
		for (const entry of live)
			counts.set(entry.path, (counts.get(entry.path) ?? 0) + 1);
		const topics = [...counts.entries()]
			.sort(([a], [b]) => a.localeCompare(b))
			.map(
				([path, count]) =>
					`- [[${path.replace(/\.md$/, "")}]] (${count} notes)`,
			)
			.join("\n");
		const text = `${rules.length ? `${grouped(rules)}\n\n` : ""}## Memory files\n${topics}\n\n(${live.length} notes are saved in these files. Use search_memory to search them and read_memory to read a file.)`;
		return { mode: "ranked", text, shown: rules.length, total: live.length };
	}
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
