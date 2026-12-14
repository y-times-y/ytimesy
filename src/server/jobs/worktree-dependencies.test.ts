import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { shareInstalledDependencies } from "./worktree-dependencies";

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0))
		fs.rmSync(root, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
	execFileSync(
		"git",
		["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
		{ cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
	).trim();

/** A repository with a package (and a workspace package) installed but not committed, and a worktree of it. */
function project(gitignore = "node_modules/\n") {
	const root = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-deps-")),
	);
	roots.push(root);
	const repo = path.join(root, "app");
	fs.mkdirSync(path.join(repo, "packages", "ui"), { recursive: true });
	git(root, "init", "-q", "-b", "main", repo);
	fs.writeFileSync(path.join(repo, "package.json"), "{}\n");
	fs.writeFileSync(path.join(repo, "pnpm-lock.yaml"), "lockfileVersion: 9\n");
	fs.writeFileSync(path.join(repo, "packages", "ui", "package.json"), "{}\n");
	fs.writeFileSync(path.join(repo, ".gitignore"), gitignore);
	git(repo, "add", ".");
	git(repo, "commit", "-qm", "first");
	for (const at of ["", "packages/ui"]) {
		const bin = path.join(repo, at, "node_modules", ".bin");
		fs.mkdirSync(bin, { recursive: true });
		fs.writeFileSync(path.join(bin, "jest"), "#!/bin/sh\necho ok\n");
	}
	const worktree = path.join(root, "app-helper");
	git(repo, "worktree", "add", "-q", "-b", "helper", worktree);
	return { repo, worktree };
}

// The owner's report: a writer helper's worktree had no node_modules, so
// "npm test" exited 127 (jest not installed).
describe("a new worktree gets the installed dependencies of the checkout it came from", () => {
	it("links each node_modules folder whose lockfile is the same, and git shows no change", () => {
		const { repo, worktree } = project();
		expect(shareInstalledDependencies(repo, worktree).sort()).toEqual([
			"node_modules",
			path.join("packages", "ui", "node_modules"),
		]);
		expect(
			fs.existsSync(path.join(worktree, "node_modules", ".bin", "jest")),
		).toBe(true);
		expect(
			fs.existsSync(
				path.join(worktree, "packages", "ui", "node_modules", ".bin", "jest"),
			),
		).toBe(true);
		expect(git(worktree, "status", "--porcelain")).toBe("");
		expect(git(repo, "status", "--porcelain")).toBe("");
	});

	it("leaves a package whose lockfile differs to the agent's own install", () => {
		const { repo, worktree } = project();
		fs.writeFileSync(
			path.join(worktree, "pnpm-lock.yaml"),
			"lockfileVersion: 8\n",
		);
		expect(shareInstalledDependencies(repo, worktree)).toEqual([]);
		expect(fs.existsSync(path.join(worktree, "node_modules"))).toBe(false);
	});

	it("never replaces dependencies the worktree installed itself", () => {
		const { repo, worktree } = project();
		fs.mkdirSync(path.join(worktree, "node_modules"));
		expect(shareInstalledDependencies(repo, worktree)).toEqual([
			path.join("packages", "ui", "node_modules"),
		]);
		expect(
			fs.lstatSync(path.join(worktree, "node_modules")).isDirectory(),
		).toBe(true);
	});

	it("keeps a link git would list out of the changes (a rule that matches folders only)", () => {
		// "node_modules/" does not match a link; "/node_modules" would.
		const { repo, worktree } = project("node_modules/\n");
		shareInstalledDependencies(repo, worktree);
		expect(
			git(worktree, "status", "--porcelain", "--untracked-files=all"),
		).toBe("");
	});
});
