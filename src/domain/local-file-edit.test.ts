import { expect, it } from "vitest";
import { localFileConflict, withWorktreeChanges } from "./local-file-edit";
import type { FileChangeEntry } from "./session-item";

const entry = (
	path: string,
	change: FileChangeEntry["change"] = "update",
	preview: string | null = path,
): FileChangeEntry => ({ path, change, additions: 1, deletions: 0, preview });

it("is a conflict only while the draft is unsaved and the file's version moved", () => {
	const base = { dirty: true, started: "v1", disk: "v2" };
	expect(localFileConflict(base)).toBe(true);
	expect(localFileConflict({ ...base, disk: "v1" })).toBe(false);
	expect(localFileConflict({ ...base, dirty: false })).toBe(false);
	// Without a version (an older app) there is nothing to compare.
	expect(localFileConflict({ ...base, started: undefined })).toBe(false);
	expect(localFileConflict({ ...base, disk: undefined })).toBe(false);
});

it("adds the worktree's own changes to the turns' changes", () => {
	const turns = [entry("a.ts"), entry("b.ts")];
	expect(
		withWorktreeChanges(turns, [entry("c.ts")]).map((c) => c.path),
	).toEqual(["a.ts", "b.ts", "c.ts"]);
});

it("the worktree's patch replaces a turn's for the same file, in the turn's place", () => {
	const turns = [entry("a.ts", "update", "turn"), entry("b.ts")];
	const merged = withWorktreeChanges(turns, [entry("a.ts", "update", "disk")]);
	expect(merged.map((c) => [c.path, c.preview])).toEqual([
		["a.ts", "disk"],
		["b.ts", "b.ts"],
	]);
});

it("returns the turns' list itself when the worktree has nothing to add", () => {
	const turns = [entry("a.ts")];
	expect(withWorktreeChanges(turns, [])).toBe(turns);
	expect(withWorktreeChanges(turns, undefined)).toBe(turns);
});
