import {
	addMemoryLine,
	deleteMemoryLine,
	type MemoryEditResult,
	type MemoryLineRef,
	memoryTopicPath,
	updateMemoryLine,
} from "../memory-edit";
import { type MemoryProject, memoryProjectKey } from "../memory-layout";
import { keywordScores } from "../memory-ranking";
import {
	type MemoryChange,
	type MemoryFiles,
	type MemoryLine,
	memoryPath,
	parseMemoryLine,
} from "../memory-repo";
import { type IndexArm, renderIndexView } from "./index-view";
import {
	checkAgentEntry,
	checkFileCount,
	MEMORY_FILE_LINES_MAX,
} from "./safety";
import { filesInScope, scopedLines } from "./scope";
import type { MemoryStore } from "./store";

/**
 * Ranks lines for a request. The hosted read hook passes cosine similarity
 * through the hybrid; a computer uses the keyword ranker, which needs no model
 * and no network.
 */
export type MemoryRanker = (
	lines: readonly MemoryLine[],
	query: string,
) => Promise<ReadonlyMap<MemoryLine, number>>;

export const keywordRanker: MemoryRanker = async (lines, query) =>
	keywordScores(lines, query);

export type MemoryWriteResult =
	| { ok: true; message: string; already?: true }
	| { ok: false; error: string };

type Built =
	| { ok: false; error: string }
	| { ok: true; done: { ok: true; message: string; already?: true } }
	| { ok: true; changes: MemoryChange[]; commit: string; reply: string };

const clipped = (text: string, max = 72) =>
	text.length > max ? `${text.slice(0, max - 1)}…` : text;
const normalized = (text: string) =>
	text.replaceAll(/\s+/g, " ").trim().toLowerCase();

/**
 * One edit as one commit: built from the files as they are, committed against
 * that snapshot, and, when another writer changed those files meanwhile (a
 * chat's save, a dream, the person in the Memory view), built again once on
 * the current state. A line gone by then is reported, not recreated.
 */
export async function commitMemoryChange(
	store: MemoryStore,
	build: (files: MemoryFiles) => Built,
): Promise<MemoryWriteResult> {
	let snapshot = await store.snapshot();
	for (let attempt = 0; attempt < 2; attempt++) {
		const built = build(snapshot.files);
		if (!built.ok) return built;
		if ("done" in built) return built.done;
		const outcome = await store.commit(snapshot, built.changes, built.commit);
		if (outcome.ok) return { ok: true, message: built.reply };
		snapshot = outcome.current;
	}
	return { ok: false, error: "Memory changed while saving; try again." };
}

/** A manual edit from the Memory view: its result, and the commit's own message. */
export async function commitEdit(
	store: MemoryStore,
	apply: (files: MemoryFiles) => MemoryEditResult,
): Promise<{ ok: true; added?: MemoryLineRef } | { ok: false; error: string }> {
	let snapshot = await store.snapshot();
	for (let attempt = 0; attempt < 2; attempt++) {
		const result = apply(snapshot.files);
		if (!result.ok) return result;
		const outcome = await store.commit(
			snapshot,
			result.changes,
			result.message,
		);
		if (outcome.ok)
			return result.added ? { ok: true, added: result.added } : { ok: true };
		snapshot = outcome.current;
	}
	return { ok: false, error: "Memory changed while saving; try again." };
}

export type RememberInput = {
	text: string;
	scope: "project" | "personal";
	/** A rule every change must follow (`scope: always`). */
	always?: boolean;
	/** A topic file name (`tooling`, `personal/style.md`); chosen from the text when absent. */
	topic?: string | null;
};
export type LineInput = { path: string; line: number };

/** The line at `path:line`, as the agent saw it in a search or a read. */
function lineAt(
	files: MemoryFiles,
	input: LineInput,
): { error: string } | { path: string; entry: MemoryLine } {
	const path = memoryPath(input.path);
	if (!path?.endsWith(".md") || path === "MEMORY.md")
		return { error: `Not a memory topic file: ${input.path}` };
	const raw = files[path]?.split("\n")[input.line - 1];
	const entry =
		raw === undefined ? null : parseMemoryLine(raw, path, input.line);
	return entry
		? { path, entry }
		: { error: `${input.path}:${input.line} is not a memory entry.` };
}

/**
 * The memory operations both backends share: what the prompt shows, search,
 * and the writes the agent makes. Storage is a MemoryStore; ranking a
 * MemoryRanker. `source` is what each written line cites (`local-chat-…`).
 */
export function createMemoryCore(deps: {
	store: MemoryStore;
	project: MemoryProject | null;
	today: () => string;
	source: string;
	ranker?: MemoryRanker;
	/** Measurement only (the dev hook): how the index is shown. */
	indexArm?: IndexArm;
}) {
	const { store, project, today, source } = deps;
	const ranker = deps.ranker ?? keywordRanker;
	const projectKey = project ? memoryProjectKey(project) : null;

	const remember = (input: RememberInput): Promise<MemoryWriteResult> => {
		const checked = checkAgentEntry(input.text);
		if (!checked.ok) return Promise.resolve(checked);
		if (input.scope === "project" && !projectKey)
			return Promise.resolve({
				ok: false,
				error:
					"This chat has no project, so there is no project memory. Save it as personal if it is about the user.",
			});
		const topic = input.topic
			? memoryTopicPath(
					input.topic.endsWith(".md") ? input.topic : `${input.topic}.md`,
				)
			: null;
		if (input.topic && !topic)
			return Promise.resolve({
				ok: false,
				error: "That topic name cannot be used.",
			});
		return commitMemoryChange(store, (files): Built => {
			const scoped = scopedLines({ files }, project);
			const key = normalized(input.text);
			if (scoped.some((entry) => normalized(entry.text) === key))
				return {
					ok: true,
					done: { ok: true, message: "Already remembered.", already: true },
				};
			const result = addMemoryLine(files, {
				text: input.text,
				project: input.scope === "project" ? projectKey : null,
				always: input.always === true,
				topic,
				today: today(),
				source,
			});
			if (!result.ok) return result;
			if (!result.added)
				return { ok: false, error: "That entry could not be added." };
			const path = result.added.path;
			const count = checkFileCount(files, path);
			if (!count.ok) return count;
			if ((files[path]?.split("\n").length ?? 0) > MEMORY_FILE_LINES_MAX)
				return {
					ok: false,
					error: `${path} is full; use another topic name.`,
				};
			return {
				ok: true,
				changes: result.changes,
				commit: `Remember ${clipped(result.added.text)}`,
				reply: `Remembered in ${path}.`,
			};
		});
	};

	const forget = (input: LineInput): Promise<MemoryWriteResult> =>
		commitMemoryChange(store, (files): Built => {
			const found = lineAt(files, input);
			if ("error" in found) return { ok: false, error: found.error };
			const result = deleteMemoryLine(files, {
				path: found.path,
				line: input.line,
				text: found.entry.text,
			});
			if (!result.ok) return result;
			return {
				ok: true,
				changes: result.changes,
				commit: `Forget ${clipped(found.entry.text)}`,
				reply: `Forgot: ${found.entry.text}`,
			};
		});

	const update = (
		input: LineInput & {
			text?: string;
			scope?: "project" | "personal";
			always?: boolean;
		},
	): Promise<MemoryWriteResult> => {
		if (input.text !== undefined) {
			const checked = checkAgentEntry(input.text);
			if (!checked.ok) return Promise.resolve(checked);
		}
		if (input.scope === "project" && !projectKey)
			return Promise.resolve({
				ok: false,
				error: "This chat has no project.",
			});
		return commitMemoryChange(store, (files): Built => {
			const found = lineAt(files, input);
			if ("error" in found) return { ok: false, error: found.error };
			const result = updateMemoryLine(
				files,
				{ path: found.path, line: input.line, text: found.entry.text },
				{
					...(input.text !== undefined ? { text: input.text } : {}),
					...(input.scope
						? { project: input.scope === "project" ? projectKey : null }
						: {}),
					...(input.always !== undefined ? { always: input.always } : {}),
				},
			);
			if (!result.ok) return result;
			return {
				ok: true,
				changes: result.changes,
				commit: `Update memory: ${clipped(input.text ?? found.entry.text)}`,
				reply: "Updated.",
			};
		});
	};

	return {
		projectKey,
		/** The topic files of this chat's scope, for search and read. */
		async files(): Promise<MemoryFiles> {
			return filesInScope((await store.snapshot()).files, project);
		},
		/** The index the prompt carries at chat start. */
		async indexView(query: string | null) {
			return renderIndexView({
				files: (await store.snapshot()).files,
				project,
				today: today(),
				query,
				...(deps.indexArm ? { arm: deps.indexArm } : {}),
			});
		},
		/** Lines of this chat's scope ranked for `query`, best first, at most `limit`. */
		async search(query: string, options: { limit?: number } = {}) {
			const lines = scopedLines(await store.snapshot(), project);
			const scores = await ranker(lines, query);
			return lines
				.filter((entry) => (scores.get(entry) ?? 0) > 0)
				.sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0))
				.slice(0, options.limit ?? 8);
		},
		remember,
		forget,
		update,
	};
}

export type MemoryCore = ReturnType<typeof createMemoryCore>;
