import {
	byRecency,
	keyMatchesProject,
	lineInScope,
	type MemoryProject,
	memoryPathScope,
} from "../memory-layout";
import { MEMORY_ENTRY, type MemoryFiles, memoryLines } from "../memory-repo";

/** Bounds the work of ranking on a turn; larger memories rank their newest lines. */
export const MAX_RANKED_LINES = 400;

/**
 * Every topic-file entry in this chat's scope: personal/ and its project's
 * folder (project-less chats: personal/ only), plus untagged legacy lines
 * until the layout migration moves them. MEMORY.md is attached on its own.
 * Shared by the hosted repo and the local files backend.
 */
export function scopedLines(
	snapshot: { readonly files: MemoryFiles; readonly head?: string | null },
	project: MemoryProject | null,
) {
	return memoryLines(snapshot.files).filter(
		(entry) => entry.path !== MEMORY_ENTRY && lineInScope(entry, project),
	);
}

/** The lines a ranker sees: this chat's scope, newest first, at most MAX_RANKED_LINES. */
export function recallableLines(
	snapshot: { readonly files: MemoryFiles; readonly head?: string | null },
	project: MemoryProject | null,
) {
	return scopedLines(snapshot, project)
		.sort(byRecency)
		.slice(0, MAX_RANKED_LINES);
}

/** The files of this chat's scope: personal/ and its project's folder (not other projects, not legacy files). */
export function filesInScope(
	files: MemoryFiles,
	project: MemoryProject | null,
) {
	return Object.fromEntries(
		Object.entries(files).filter(([path]) => {
			const scope = memoryPathScope(path);
			return (
				scope.kind === "personal" ||
				(scope.kind === "project" &&
					project !== null &&
					keyMatchesProject(scope.key, project))
			);
		}),
	);
}
