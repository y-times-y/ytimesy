import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ensureChatWorktree } from "./device-workspace";
import {
	helperForkRegistry,
	noteHelperForkReported,
	sweepHelperForks,
	takeHelperFork,
} from "./local-helper-forks";
import { forkLocalWorktree } from "./local-workspace-machines";

/**
 * A finished writer's worktree on this computer goes after the grace period
 * (local-helper-forks.ts); its branch stays, and a resumed writer gets it back.
 */
let base: string;
let env: NodeJS.ProcessEnv;
let repo: string;
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();

beforeEach(() => {
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-forks-")));
	env = {
		...process.env,
		HOME: base,
		YTIMESY_STATE_DIR: path.join(base, "state"),
		GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
		GIT_CONFIG_NOSYSTEM: "1",
	};
	fs.writeFileSync(
		path.join(base, "gitconfig"),
		"[user]\n\tname = Ada\n\temail = ada@example.com\n[init]\n\tdefaultBranch = main\n",
	);
	repo = path.join(base, "code", "app");
	fs.mkdirSync(repo, { recursive: true });
	git(repo, "init", "--quiet");
	fs.writeFileSync(path.join(repo, "app.ts"), "export const v = 1;\n");
	git(repo, "add", ".");
	git(repo, "commit", "--quiet", "-m", "first");
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

it("removes a reported writer's worktree after the grace period and gives it back when the writer resumes", async () => {
	const lead = await ensureChatWorktree(
		repo,
		"11111111-1111-4111-8111-111111111111",
		env,
	);
	const fork = forkLocalWorktree(lead.directory, "ytimesy-ag-writer1", env);
	const directory = fork.vm.slice("local-dir:".length);
	// The writer's work, committed on its branch by the export.
	fs.writeFileSync(path.join(directory, "parser.ts"), "export {};\n");
	git(directory, "add", ".");
	git(directory, "commit", "--quiet", "-m", "wip (ytimesy agent 1)");
	expect(noteHelperForkReported(directory, env, 1_000)).toBe(true);

	// Not before the grace period.
	expect(
		sweepHelperForks({ env, now: 1_000 + 59_000, graceMs: 60_000 }),
	).toEqual([]);
	expect(fs.existsSync(directory)).toBe(true);
	// Then the worktree goes; the branch and the lead's worktree stay.
	expect(
		sweepHelperForks({ env, now: 1_000 + 60_000, graceMs: 60_000 }),
	).toEqual([directory]);
	expect(fs.existsSync(directory)).toBe(false);
	expect(fs.existsSync(lead.directory)).toBe(true);
	expect(
		git(repo, "branch", "--list", "ytimesy/local-ytimesy-ag-writer1"),
	).toContain("ytimesy/local-ytimesy-ag-writer1");
	// A second sweep has nothing left to do.
	expect(
		sweepHelperForks({ env, now: 1_000 + 120_000, graceMs: 60_000 }),
	).toEqual([]);

	// The writer is resumed: its worktree is back, as it was committed.
	expect(takeHelperFork(directory, env)).toBe(true);
	expect(fs.readFileSync(path.join(directory, "parser.ts"), "utf8")).toBe(
		"export {};\n",
	);
	expect(git(directory, "symbolic-ref", "--short", "HEAD")).toBe(
		"ytimesy/local-ytimesy-ag-writer1",
	);
	// In use again: no longer due for removal.
	expect(fs.readdirSync(helperForkRegistry(env))).toEqual([]);
	expect(
		sweepHelperForks({ env, now: 1_000 + 999_000, graceMs: 60_000 }),
	).toEqual([]);
	expect(fs.existsSync(directory)).toBe(true);
});

it("never registers or removes a chat's own worktree", async () => {
	const lead = await ensureChatWorktree(
		repo,
		"11111111-1111-4111-8111-111111111111",
		env,
	);
	expect(noteHelperForkReported(lead.directory, env, 1_000)).toBe(false);
	expect(sweepHelperForks({ env, now: 10_000_000, graceMs: 1 })).toEqual([]);
	expect(fs.existsSync(lead.directory)).toBe(true);
});

it("leaves a fork whose worktree was switched to another branch", async () => {
	const lead = await ensureChatWorktree(
		repo,
		"11111111-1111-4111-8111-111111111111",
		env,
	);
	const fork = forkLocalWorktree(lead.directory, "ytimesy-ag-writer2", env);
	const directory = fork.vm.slice("local-dir:".length);
	expect(noteHelperForkReported(directory, env, 1_000)).toBe(true);
	git(directory, "checkout", "--quiet", "-b", "my-own-work");
	expect(sweepHelperForks({ env, now: 10_000_000, graceMs: 1 })).toEqual([]);
	expect(fs.existsSync(directory)).toBe(true);
});
