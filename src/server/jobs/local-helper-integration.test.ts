import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import {
	applyWriterPatchToParent,
	forkWriterWorkspace,
	transferWriterPatch,
} from "../services/subagent-writer";
import {
	committedChanges,
	ensureChatWorktree,
	localTurnCommit,
} from "./device-workspace";
import {
	localWorkspaceId,
	localWorkspaceMachines,
} from "./local-workspace-machines";

/**
 * A writer's finished work reaches its lead's own checkout on this computer
 * (docs/local-execution.md, "Helpers"): the runtime applies the writer's
 * patch to the chat's worktree, the lead's turn commit takes it onto the
 * chat's branch, and a patch that does not apply changes nothing and says why.
 * Real git in temporary repositories.
 */
let base: string;
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

async function computer() {
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-integ-")));
	const env: NodeJS.ProcessEnv = {
		...process.env,
		HOME: base,
		GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
		GIT_CONFIG_NOSYSTEM: "1",
	};
	for (const key of [
		"GIT_AUTHOR_NAME",
		"GIT_AUTHOR_EMAIL",
		"GIT_COMMITTER_NAME",
		"GIT_COMMITTER_EMAIL",
	])
		delete env[key];
	fs.writeFileSync(
		path.join(base, "gitconfig"),
		"[user]\n\tname = Ada\n\temail = ada@example.com\n[init]\n\tdefaultBranch = main\n",
	);
	const git = (cwd: string, ...args: string[]) =>
		execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
	const repo = path.join(base, "code", "app");
	fs.mkdirSync(repo, { recursive: true });
	git(repo, "init", "--quiet");
	fs.writeFileSync(path.join(repo, "app.ts"), "export const v = 1;\n");
	git(repo, "add", ".");
	git(repo, "commit", "--quiet", "-m", "first");
	const lead = await ensureChatWorktree(
		repo,
		"22222222-2222-4222-8222-222222222222",
		env,
	);
	const machines = localWorkspaceMachines({
		env,
		shimDirectory: path.join(base, "bin"),
	});
	const leadVm = localWorkspaceId(lead.directory);
	/** A writer forked from the lead's checkout, its work exported back. */
	const writer = async (slug: string, work: (directory: string) => void) => {
		const fork = await forkWriterWorkspace({
			machines,
			parentVm: leadVm,
			slug,
		});
		work(fork.cwd);
		const patch = await transferWriterPatch({
			machines,
			forkVm: fork.vm,
			parentVm: leadVm,
			label: slug,
			base: fork.base,
			parentHead: fork.parentHead,
		});
		return { fork, patch };
	};
	return { env, git, repo, lead, machines, leadVm, writer };
}

it("brings a finished writer's file into the lead's worktree and the lead's turn commit", async () => {
	const { env, git, lead, machines, leadVm, writer } = await computer();
	const branchBefore = git(lead.directory, "rev-parse", "HEAD");
	const { patch } = await writer("ytimesy-ag-w1", (directory) =>
		fs.writeFileSync(
			path.join(directory, "parser.ts"),
			"export const p = 1;\n",
		),
	);
	expect(patch).not.toBeNull();
	// The writer's own fork branch holds its commit; the lead's did not move.
	expect(git(lead.directory, "rev-parse", "HEAD")).toBe(branchBefore);
	expect(git(lead.directory, "status", "--porcelain")).toBe("");

	const applied = await applyWriterPatchToParent({
		machines,
		parentVm: leadVm,
		patchPath: patch?.path as string,
	});
	expect(applied).toEqual({ applied: true });
	expect(fs.readFileSync(path.join(lead.directory, "parser.ts"), "utf8")).toBe(
		"export const p = 1;\n",
	);

	// The lead's own turn commit takes it, attributed as every local commit is.
	const commit = await localTurnCommit(env)(
		{ cwd: lead.directory } as never,
		"Add the parser",
	);
	expect(commit?.changes?.map((file) => file.path)).toEqual(["parser.ts"]);
	expect(git(lead.directory, "rev-parse", "HEAD")).not.toBe(branchBefore);
	expect(git(lead.directory, "status", "--porcelain")).toBe("");
	expect(
		(await committedChanges(lead.directory, env)).map((file) => file.path),
	).toEqual(["parser.ts"]);
	expect(git(lead.directory, "log", "-1", "--format=%an|%cn")).toBe(
		`${git(lead.directory, "config", "--get", "user.name")}|ytimesy-agent[bot]`,
	);
	expect(git(lead.directory, "log", "-1", "--format=%B")).toMatch(
		/Co-authored-by/i,
	);
});

it("keeps the lead's own uncommitted work beside the writer's and commits both", async () => {
	const { env, git, lead, machines, leadVm, writer } = await computer();
	fs.writeFileSync(path.join(lead.directory, "notes.md"), "lead's notes\n");
	const { patch } = await writer("ytimesy-ag-w2", (directory) =>
		fs.writeFileSync(
			path.join(directory, "parser.ts"),
			"export const p = 1;\n",
		),
	);
	// The writer's fork started from the lead's work, so its patch holds only its own file.
	expect(patch?.files).toEqual(["parser.ts"]);
	expect(
		await applyWriterPatchToParent({
			machines,
			parentVm: leadVm,
			patchPath: patch?.path as string,
		}),
	).toEqual({ applied: true });
	const commit = await localTurnCommit(env)(
		{ cwd: lead.directory } as never,
		"Parser and notes",
	);
	expect(commit?.changes?.map((file) => file.path).sort()).toEqual([
		"notes.md",
		"parser.ts",
	]);
	expect(git(lead.directory, "status", "--porcelain")).toBe("");
});

it("changes nothing and says why when the lead changed the same lines meanwhile", async () => {
	const { git, lead, machines, leadVm, writer } = await computer();
	const { patch } = await writer("ytimesy-ag-w3", (directory) =>
		fs.writeFileSync(path.join(directory, "app.ts"), "export const v = 3;\n"),
	);
	// The lead edited the same line while the writer worked.
	fs.writeFileSync(
		path.join(lead.directory, "app.ts"),
		"export const v = 2;\n",
	);
	const result = await applyWriterPatchToParent({
		machines,
		parentVm: leadVm,
		patchPath: patch?.path as string,
	});
	expect(result.applied).toBe(false);
	if (!result.applied) expect(result.reason.length).toBeGreaterThan(0);
	const text = fs.readFileSync(path.join(lead.directory, "app.ts"), "utf8");
	expect(text).toBe("export const v = 2;\n");
	expect(text).not.toContain("<<<<<<<");
	// The patch and its ref stay for the lead to resolve by hand.
	expect(fs.existsSync(patch?.path as string)).toBe(true);
	expect(
		git(lead.directory, "rev-parse", "--verify", patch?.ref as string),
	).toBeTruthy();
});
