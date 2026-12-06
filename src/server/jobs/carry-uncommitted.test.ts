import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { carryNotice, carryUncommittedChanges } from "./carry-uncommitted.ts";

let base: string;
let repo: string;
let tree: string;
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" });
beforeEach(() => {
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-carry-")));
	repo = path.join(base, "repo");
	tree = path.join(base, "tree");
	fs.mkdirSync(repo);
	git(repo, "init", "--quiet", "-b", "main");
	git(repo, "config", "user.email", "t@example.com");
	git(repo, "config", "user.name", "t");
	fs.writeFileSync(path.join(repo, "a.txt"), "one\ntwo\n");
	fs.writeFileSync(path.join(repo, "gone.txt"), "x\n");
	git(repo, "add", ".");
	git(repo, "commit", "--quiet", "-m", "init");
	git(repo, "worktree", "add", "--quiet", "-b", "chat", tree, "HEAD");
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

it("carries tracked edits, deletions and untracked files, and leaves the original as it was", async () => {
	fs.writeFileSync(path.join(repo, "a.txt"), "one\nTWO\n");
	fs.rmSync(path.join(repo, "gone.txt"));
	fs.mkdirSync(path.join(repo, "src"));
	fs.writeFileSync(path.join(repo, "src", "new.ts"), "export {};\n");
	fs.writeFileSync(path.join(repo, ".gitignore"), "ignored.log\n");
	fs.writeFileSync(path.join(repo, "ignored.log"), "nope\n");
	const before = git(repo, "status", "--porcelain");
	const result = await carryUncommittedChanges(repo, tree);
	expect(result).toMatchObject({ changed: 2, skipped: 0 });
	expect(fs.readFileSync(path.join(tree, "a.txt"), "utf8")).toBe("one\nTWO\n");
	expect(fs.existsSync(path.join(tree, "gone.txt"))).toBe(false);
	expect(fs.readFileSync(path.join(tree, "src", "new.ts"), "utf8")).toBe(
		"export {};\n",
	);
	expect(fs.existsSync(path.join(tree, "ignored.log"))).toBe(false);
	// Read only: the original is exactly as it was.
	expect(git(repo, "status", "--porcelain")).toBe(before);
	expect(fs.readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("one\nTWO\n");
	expect(carryNotice(result)).toContain("The original folder was not touched.");
});

it("says nothing when the folder is clean", async () => {
	const result = await carryUncommittedChanges(repo, tree);
	expect(result).toEqual({ changed: 0, untracked: 0, skipped: 0 });
	expect(carryNotice(result)).toBeNull();
});
