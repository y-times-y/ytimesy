import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import {
	forkWriterWorkspace,
	transferWriterPatch,
} from "../services/subagent-writer";
import { ensureChatWorktree } from "./device-workspace";
import {
	localWorkspaceId,
	localWorkspaceMachines,
} from "./local-workspace-machines";

/**
 * A writer subagent of a local chat (docs/local-execution.md): the product's
 * own fork and export (subagent-writer.ts) over this computer's workspaces,
 * where a fork is a git worktree beside the lead's.
 */
let base: string;
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

it("forks the lead's checkout as it is, and brings the writer's work back", async () => {
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-fork-")));
	const env = {
		...process.env,
		HOME: base,
		GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
		GIT_CONFIG_NOSYSTEM: "1",
	};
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
	// The lead's chat: its worktree, with work not committed yet.
	const lead = await ensureChatWorktree(
		repo,
		"11111111-1111-4111-8111-111111111111",
		env,
	);
	fs.writeFileSync(
		path.join(lead.directory, "app.ts"),
		"export const v = 2;\n",
	);
	fs.writeFileSync(path.join(lead.directory, "notes.md"), "lead's notes\n");
	const leadStatus = git(lead.directory, "status", "--porcelain");
	const machines = localWorkspaceMachines({
		env,
		shimDirectory: path.join(base, "bin"),
	});
	const leadVm = localWorkspaceId(lead.directory);

	const fork = await forkWriterWorkspace({
		machines,
		parentVm: leadVm,
		slug: "ytimesy-ag-writer1",
	});
	// The writer starts from the lead's work, uncommitted parts included...
	expect(fs.readFileSync(path.join(fork.cwd, "app.ts"), "utf8")).toBe(
		"export const v = 2;\n",
	);
	expect(fs.readFileSync(path.join(fork.cwd, "notes.md"), "utf8")).toBe(
		"lead's notes\n",
	);
	expect(fork.parentHead).toBe(git(lead.directory, "rev-parse", "HEAD"));
	// ...and the lead's checkout is exactly as it was.
	expect(git(lead.directory, "status", "--porcelain")).toBe(leadStatus);

	// The writer's work.
	fs.writeFileSync(
		path.join(fork.cwd, "parser.ts"),
		"export function parse() {}\n",
	);
	const patch = await transferWriterPatch({
		machines,
		forkVm: fork.vm,
		parentVm: leadVm,
		label: "w1",
		base: fork.base,
		parentHead: fork.parentHead,
	});
	expect(patch).not.toBeNull();
	// The lead can see and apply it: its ref is in the lead's repository.
	expect(patch?.ref).toBeTruthy();
	const changed = git(
		lead.directory,
		"diff",
		"--name-only",
		fork.base,
		patch?.ref as string,
	);
	expect(changed.split("\n")).toEqual(["parser.ts"]);
	// The lead's own work is still untouched.
	expect(git(lead.directory, "status", "--porcelain")).toBe(leadStatus);
}, 60_000);
