import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { localGitGuard, REFUSED_PUSH_FILE } from "./local-git-guard";

/** A clone of a "GitHub" repository (a bare one) on the user's computer. */
let base: string;
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

async function computer() {
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-guard-")));
	const env: NodeJS.ProcessEnv = {
		...process.env,
		HOME: base,
		GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_AUTHOR_NAME: "Ada",
		GIT_AUTHOR_EMAIL: "ada@example.com",
		GIT_COMMITTER_NAME: "Ada",
		GIT_COMMITTER_EMAIL: "ada@example.com",
	};
	fs.writeFileSync(
		path.join(base, "gitconfig"),
		// The URL as GitHub's, served by the bare repository.
		`[init]\n\tdefaultBranch = main\n[url "${path.join(base, "remote.git")}"]\n\tinsteadOf = https://github.com/acme/app.git\n`,
	);
	const run = (cwd: string, args: string[], extra: NodeJS.ProcessEnv = {}) =>
		spawnSync("git", args, {
			cwd,
			env: { ...env, ...extra },
			encoding: "utf8",
		});
	execFileSync(
		"git",
		["init", "--bare", "--quiet", path.join(base, "remote.git")],
		{
			env,
		},
	);
	const repo = path.join(base, "app");
	fs.mkdirSync(repo);
	run(repo, ["init", "--quiet"]);
	fs.writeFileSync(path.join(repo, "README.md"), "# app\n");
	run(repo, ["add", "."]);
	run(repo, ["commit", "--quiet", "-m", "first"]);
	run(repo, ["remote", "add", "origin", "https://github.com/acme/app.git"]);
	run(repo, ["push", "--quiet", "-u", "origin", "main"]);
	run(repo, ["remote", "set-head", "origin", "main"]);
	const guard = await localGitGuard(path.join(base, "hooks"), env);
	const agent = (args: string[], extra: NodeJS.ProcessEnv = {}) =>
		run(repo, args, { ...guard, ...extra });
	const commit = (file: string) => {
		fs.writeFileSync(path.join(repo, file), `${file}\n`);
		agent(["add", file]);
		return agent(["commit", "--quiet", "-m", file]);
	};
	return { repo, run, agent, commit };
}

it("refuses the agent's push to the default branch and records it for the card", async () => {
	const { repo, run, agent, commit } = await computer();
	const before = run(repo, ["rev-parse", "origin/main"]).stdout.trim();
	commit("a.txt");
	const pushed = agent(["push", "origin", "main"]);
	expect(pushed.status).not.toBe(0);
	expect(pushed.stderr).toContain(
		"Pushing to main on acme/app needs the user's approval.",
	);
	expect(pushed.stderr).toContain('request_push_approval with repo "acme/app"');
	const record = JSON.parse(
		fs.readFileSync(path.join(repo, ".git", REFUSED_PUSH_FILE), "utf8"),
	);
	expect(record).toEqual({
		owner: "acme",
		name: "app",
		branch: "main",
		oldId: before,
		newId: run(repo, ["rev-parse", "HEAD"]).stdout.trim(),
	});
	// Nothing reached GitHub.
	expect(run(repo, ["ls-remote", "origin", "main"]).stdout).toContain(before);
});

it("lets the agent push its own branch, and the user push main (no guard)", async () => {
	const { repo, run, agent, commit } = await computer();
	commit("b.txt");
	expect(
		agent(["push", "--quiet", "origin", "HEAD:refs/heads/ytimesy/local-x"])
			.status,
	).toBe(0);
	// The user's own git (and the desktop's approved push) has no guard.
	expect(run(repo, ["push", "--quiet", "origin", "main"]).status).toBe(0);
});

it("lets the project's 'push without asking' through", async () => {
	const { agent, commit } = await computer();
	commit("c.txt");
	expect(
		agent(["push", "--quiet", "origin", "main"], {
			YTIMESY_ALLOW_DEFAULT_PUSH: "1",
		}).status,
	).toBe(0);
});

it("still runs the repository's own hooks, in .git/hooks or a configured hooksPath", async () => {
	const { repo, run, commit } = await computer();
	const marker = path.join(base, "ran.txt");
	const hook = `#!/bin/sh\necho "$0" >> ${JSON.stringify(marker)}\n`;
	fs.writeFileSync(path.join(repo, ".git", "hooks", "pre-commit"), hook, {
		mode: 0o755,
	});
	expect(commit("d.txt").status).toBe(0);
	expect(fs.readFileSync(marker, "utf8")).toContain(".git/hooks/pre-commit");
	// Husky style: core.hooksPath in the repository's config.
	fs.mkdirSync(path.join(repo, ".husky"));
	fs.writeFileSync(
		path.join(repo, ".husky", "pre-commit"),
		"#!/bin/sh\nexit 7\n",
		{
			mode: 0o755,
		},
	);
	run(repo, ["config", "core.hooksPath", ".husky"]);
	// Its hook refuses the commit, as it would without ytimesy.
	expect(commit("e.txt").status).not.toBe(0);
});
