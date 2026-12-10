import type { FileChangeEntry } from "./session-item";

/**
 * Editing a file of a chat that runs on this computer: the running agent may
 * write the same file. The draft remembers the version it started from; when
 * the file on disk is at another version while the draft is unsaved, the user
 * chooses (keep mine or reload) instead of one silently overwriting the other.
 */
export function localFileConflict(input: {
	readonly dirty: boolean;
	/** The version the draft started from. */
	readonly started?: string;
	/** The version on disk now. */
	readonly disk?: string;
}): boolean {
	return (
		input.dirty &&
		input.started !== undefined &&
		input.disk !== undefined &&
		input.started !== input.disk
	);
}

/**
 * The Diffs tab of a chat on this computer: the turns' own changes, plus what
 * the worktree has changed since its last commit (a saved edit). A file in
 * both shows the worktree's patch, in the turn's place; a turn's commit then
 * takes the edit in and the worktree has nothing left to add.
 */
export function withWorktreeChanges(
	turns: readonly FileChangeEntry[],
	worktree: readonly FileChangeEntry[] | undefined,
): readonly FileChangeEntry[] {
	if (!worktree || worktree.length === 0) return turns;
	const latest = new Map(worktree.map((change) => [change.path, change]));
	const merged = turns.map((change) => latest.get(change.path) ?? change);
	const shown = new Set(turns.map((change) => change.path));
	return [...merged, ...worktree.filter((change) => !shown.has(change.path))];
}
