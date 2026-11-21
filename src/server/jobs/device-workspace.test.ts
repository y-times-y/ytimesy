import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { LOCAL_COMMIT_FALLBACK, localTurnCommit } from "./device-workspace";

let base: string;
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

/** A repository on a computer whose git may have no name or email. */
function computer(identity: string) {
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-commit-")));
	fs.writeFileSync(path.join(base, "gitconfig"), identity);
	const env = {
		...process.env,
		HOME: base,
		GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_AUTHOR_NAME: "",
		GIT_AUTHOR_EMAIL: "",
		GIT_COMMITTER_NAME: "",
		GIT_COMMITTER_EMAIL: "",
		EMAIL: "",
	};
	for (const key of Object.keys(env))
		if (env[key as keyof typeof env] === "")
			delete env[key as keyof typeof env];
	const cwd = path.join(base, "app");
	fs.mkdirSync(cwd);
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
	git("init", "--quiet", "-b", "main");
	fs.writeFileSync(path.join(cwd, "README.md"), "# app\n");
	git("add", ".");
	git(
		"-c",
		"user.name=Setup",
		"-c",
		"user.email=setup@example.com",
		"commit",
		"--quiet",
		"-m",
		"first",
	);
	fs.writeFileSync(path.join(cwd, "hello.txt"), "hello\n");
	return { cwd, env, git };
}

it("commits on a computer whose git has no name or email", async () => {
	const { cwd, env, git } = computer("");
	const result = await localTurnCommit(env)({ cwd } as never, "Add hello.txt");
	expect(result?.notice).toContain("Committed on main");
	expect(git("log", "-1", "--format=%an <%ae>")).toBe(
		`${LOCAL_COMMIT_FALLBACK.name} <${LOCAL_COMMIT_FALLBACK.email}>`,
	);
	expect(git("show", "--name-only", "--format=")).toBe("hello.txt");
});

it("keeps the person's own git identity when there is one", async () => {
	const { cwd, env, git } = computer(
		"[user]\n\tname = Ada\n\temail = ada@example.com\n",
	);
	await localTurnCommit(env)({ cwd } as never, "Add hello.txt");
	expect(git("log", "-1", "--format=%an <%ae>")).toBe("Ada <ada@example.com>");
});
