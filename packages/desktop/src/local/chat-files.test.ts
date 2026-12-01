import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { listChatFiles, readChatFile } from "./chat-files.ts";

const SESSION = "abcdef12-0000-4000-8000-000000000000";
let base: string;
let repo: string;
let worktree: string;
const allows = (folder: string) => folder === repo;
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, stdio: "pipe" });

beforeEach(() => {
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-files-")));
	repo = path.join(base, "app");
	fs.mkdirSync(repo);
	git(repo, "init", "--quiet", "-b", "main");
	git(repo, "config", "user.email", "t@example.com");
	git(repo, "config", "user.name", "t");
	fs.writeFileSync(path.join(repo, "README.md"), "# hi\n");
	git(repo, "add", ".");
	git(repo, "commit", "--quiet", "-m", "init");
	worktree = path.join(base, ".ytimesy-worktrees", "app-abcdef12");
	git(
		repo,
		"worktree",
		"add",
		"--quiet",
		"-b",
		"ytimesy/local-abcdef12",
		worktree,
	);
	fs.mkdirSync(path.join(worktree, "src"));
	fs.writeFileSync(path.join(worktree, "src", "b.ts"), "export const b = 1;\n");
	fs.writeFileSync(path.join(worktree, "a.txt"), "a\n");
	fs.mkdirSync(path.join(worktree, "node_modules", "x"), { recursive: true });
	fs.writeFileSync(path.join(worktree, "node_modules", "x", "i.js"), "x");
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

it("lists files only, sorted, without .git and node_modules", async () => {
	expect(await listChatFiles(repo, SESSION, allows)).toEqual({
		paths: ["README.md", "a.txt", "src/b.ts"],
		truncated: false,
	});
});

it("an empty worktree lists nothing, and a chat without one is refused", async () => {
	for (const file of ["README.md", "a.txt", "src"])
		fs.rmSync(path.join(worktree, file), { recursive: true });
	expect((await listChatFiles(repo, SESSION, allows)).paths).toEqual([]);
	fs.rmSync(worktree, { recursive: true, force: true });
	await expect(listChatFiles(repo, SESSION, allows)).rejects.toThrow(
		"no folder",
	);
});

it("caps the listing and says so", async () => {
	const listing = await listChatFiles(repo, SESSION, allows, undefined, 2);
	expect(listing.paths).toHaveLength(2);
	expect(listing.truncated).toBe(true);
});

it("reads a text file", async () => {
	expect(await readChatFile(repo, SESSION, "src/b.ts", allows)).toEqual({
		text: "export const b = 1;\n",
		truncated: false,
	});
});

it("marks binary and too-large files", async () => {
	fs.writeFileSync(path.join(worktree, "bin.dat"), Buffer.from([1, 0, 2]));
	expect(await readChatFile(repo, SESSION, "bin.dat", allows)).toEqual({
		binary: true,
	});
	fs.writeFileSync(path.join(worktree, "big.txt"), "x".repeat(2000));
	expect(
		await readChatFile(repo, SESSION, "big.txt", allows, undefined, 1000),
	).toEqual({ tooLarge: true });
});

it("refuses a folder not picked, bad session ids and non-string input", async () => {
	await expect(listChatFiles(repo, SESSION, () => false)).rejects.toThrow(
		"did not pick",
	);
	await expect(listChatFiles(repo, "../x", allows)).rejects.toThrow(
		"Invalid chat",
	);
	await expect(readChatFile(repo, "nope", "a.txt", allows)).rejects.toThrow(
		"Invalid chat",
	);
	await expect(readChatFile(repo, SESSION, 5, allows)).rejects.toThrow(
		"Invalid path",
	);
	await expect(readChatFile(repo, SESSION, "", allows)).rejects.toThrow(
		"Invalid path",
	);
});

it("refuses absolute paths, .. segments and NUL", async () => {
	fs.writeFileSync(path.join(base, "secret.txt"), "s");
	for (const bad of [
		path.join(worktree, "a.txt"),
		"/etc/passwd",
		"../secret.txt",
		"src/../../secret.txt",
		"src/..",
		"a\0.txt",
		"C:\\x",
	])
		await expect(readChatFile(repo, SESSION, bad, allows)).rejects.toThrow(
			"Invalid path",
		);
});

it("refuses a symlink that escapes the worktree, and a missing file", async () => {
	fs.writeFileSync(path.join(base, "secret.txt"), "s");
	fs.symlinkSync(
		path.join(base, "secret.txt"),
		path.join(worktree, "link.txt"),
	);
	fs.symlinkSync(base, path.join(worktree, "linkdir"));
	await expect(readChatFile(repo, SESSION, "link.txt", allows)).rejects.toThrow(
		"Invalid path",
	);
	await expect(
		readChatFile(repo, SESSION, "linkdir/secret.txt", allows),
	).rejects.toThrow("Invalid path");
	await expect(readChatFile(repo, SESSION, "nope.txt", allows)).rejects.toThrow(
		"Could not read",
	);
	// An escaping link is not listed either.
	expect((await listChatFiles(repo, SESSION, allows)).paths).not.toContain(
		"link.txt",
	);
});

it("follows a symlink that stays inside the worktree", async () => {
	fs.symlinkSync("a.txt", path.join(worktree, "alias.txt"));
	expect(await readChatFile(repo, SESSION, "alias.txt", allows)).toEqual({
		text: "a\n",
		truncated: false,
	});
});
