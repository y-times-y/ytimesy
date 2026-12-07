import type { MemoryChange, MemoryFiles } from "../memory-repo";

/**
 * What the shared memory core needs from a place that keeps memory: the hosted
 * repo (src/server/adapters/memory-repos.ts) and the files on this computer
 * (src/server/adapters/local-memory-files.ts) both satisfy it. The core never
 * imports a fetch, a database or a Worker binding.
 */
export type MemorySnapshot = { head: string | null; files: MemoryFiles };

export type MemoryCommitOutcome =
	| { ok: true; hash: string | null }
	| { ok: false; reason: "conflict"; current: MemorySnapshot };

export type MemoryStore = {
	snapshot(): Promise<MemorySnapshot>;
	/**
	 * One commit turning `base` into base + `changes`; a concurrent change to
	 * any of those files is reported (with the current state), never merged.
	 */
	commit(
		base: MemorySnapshot,
		changes: readonly MemoryChange[],
		message: string,
	): Promise<MemoryCommitOutcome>;
};
