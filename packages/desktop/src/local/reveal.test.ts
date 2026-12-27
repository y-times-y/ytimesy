import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { chatWorktreeToReveal } from "./reveal.ts";

const SESSION = "abcdef12-0000-4000-8000-000000000000";
let base: string;
let repo: string;
beforeEach(() => {
	base = fs.realpathSync.native(
		fs.mkdtempSync(path.join(os.tmpdir(), "yt-reveal-")),
	);
	repo = path.join(base, "app");
	fs.mkdirSync(repo);
	execFileSync("git", ["init", "--quiet", "-b", "main"], { cwd: repo });
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

it("works out the chat's worktree itself from an allowed folder and a chat id", async () => {
	const allows = (folder: string) => folder === repo;
	const worktree = path.join(base, ".ytimesy-worktrees", "app-abcdef12");
	// Nothing to show before the chat's first turn made its worktree.
	await expect(chatWorktreeToReveal(repo, SESSION, allows)).rejects.toThrow(
		"no folder",
	);
	fs.mkdirSync(worktree, { recursive: true });
	expect(await chatWorktreeToReveal(repo, SESSION, allows)).toBe(worktree);
});

it("refuses a folder this computer did not pick", async () => {
	await expect(
		chatWorktreeToReveal(repo, SESSION, () => false),
	).rejects.toThrow("did not pick");
	await expect(
		chatWorktreeToReveal("/", SESSION, (folder) => folder === repo),
	).rejects.toThrow("did not pick");
});

it("refuses a session id that is not a UUID, and values that are not strings", async () => {
	const allows = () => true;
	for (const bad of ["../../etc", "abcdef12", `${SESSION}/../x`, "", 5, null])
		await expect(chatWorktreeToReveal(repo, bad, allows)).rejects.toThrow(
			"Invalid chat",
		);
	await expect(chatWorktreeToReveal({}, SESSION, allows)).rejects.toThrow(
		"Invalid chat",
	);
});
