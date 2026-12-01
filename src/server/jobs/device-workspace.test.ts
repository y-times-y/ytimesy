import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import {
	deviceApiTurnWorkspace,
	ensureChatWorktree,
	LOCAL_COMMIT_FALLBACK,
	localTurnCommit,
	pushApprovedLocally,
	pushChatBranch,
} from "./device-workspace";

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

it("moves a chat to the cloud with all its work, the uncommitted part too", async () => {
	const { cwd, env, git } = computer("");
	const remote = path.join(base, "remote.git");
	execFileSync("git", ["init", "--bare", "--quiet", remote], { env });
	git("remote", "add", "origin", remote);
	fs.rmSync(path.join(cwd, "hello.txt"));
	const session = "abcdef12-0000-4000-8000-000000000000";
	const worktree = await ensureChatWorktree(cwd, session, env);
	// A turn committed one file; the chat then left another uncommitted.
	fs.writeFileSync(path.join(worktree.directory, "a.txt"), "a\n");
	await localTurnCommit(env)({ cwd: worktree.directory } as never, "Add a");
	fs.writeFileSync(path.join(worktree.directory, "b.txt"), "b\n");
	const branch = await pushChatBranch(cwd, session, env);
	expect(branch).toBe("ytimesy/local-abcdef12");
	const pushed = execFileSync(
		"git",
		["--git-dir", remote, "ls-tree", "-r", "--name-only", branch],
		{ env, encoding: "utf8" },
	);
	expect(pushed.split("\n")).toEqual(
		expect.arrayContaining(["README.md", "a.txt", "b.txt"]),
	);
});

it("pushes an approved commit with the user's git, and only while main is where it was", async () => {
	const { cwd, env, git } = computer(
		"[user]\n\tname = Ada\n\temail = ada@example.com\n",
	);
	const remote = path.join(base, "remote.git");
	execFileSync("git", ["init", "--bare", "--quiet", remote], { env });
	fs.appendFileSync(
		path.join(base, "gitconfig"),
		`[url "${remote}"]\n\tinsteadOf = https://github.com/acme/app.git\n`,
	);
	git("remote", "add", "origin", "https://github.com/acme/app.git");
	git("push", "--quiet", "origin", "main");
	const oldId = git("rev-parse", "main");
	git("add", "hello.txt");
	git("commit", "--quiet", "-m", "hello");
	const newId = git("rev-parse", "HEAD");
	const request = { owner: "acme", name: "app", branch: "main", oldId, newId };
	const onRemote = () =>
		execFileSync("git", ["--git-dir", remote, "rev-parse", "main"], {
			env,
			encoding: "utf8",
		}).trim();
	// main moved since the agent's push was refused: nothing is pushed.
	expect(
		await pushApprovedLocally(cwd, { ...request, oldId: newId }, env),
	).toEqual({ answer: "outdated", detail: "" });
	expect(onRemote()).toBe(oldId);
	// A commit this computer no longer has.
	expect(
		(await pushApprovedLocally(cwd, { ...request, newId: "f".repeat(40) }, env))
			.answer,
	).toBe("failed");
	// The approved one.
	expect(await pushApprovedLocally(cwd, request, env)).toEqual({
		answer: "pushed",
		detail: "",
	});
	expect(onRemote()).toBe(newId);
	// A remote that is not the card's repository is never used.
	expect(
		(await pushApprovedLocally(cwd, { ...request, name: "other" }, env)).detail,
	).toContain("no remote on this computer points at acme/other");
});

it("refuses a picked folder inside a larger repository and names its top folder", async () => {
	const { cwd, env } = computer("");
	const inner = path.join(cwd, "packages", "web");
	fs.mkdirSync(inner, { recursive: true });
	const session = "abcdef12-0000-4000-8000-000000000001";
	await expect(ensureChatWorktree(inner, session, env)).rejects.toThrow(
		`Pick the top folder of the repository: ${cwd}`,
	);
	// The top folder itself still works.
	await expect(ensureChatWorktree(cwd, session, env)).resolves.toBeTruthy();
});

it("decides the default-branch push guard from this computer's own choice, never the edge's", async () => {
	const { cwd, env } = computer("");
	const variables = new Map<string, string>();
	const workspace = (allowDefaultPush?: (folder: string) => boolean) =>
		deviceApiTurnWorkspace({
			session: {
				port: async () => ({ folder: cwd, allowDefaultBranchPush: true }),
			} as never,
			allowed: () => true,
			env,
			variables: { set: (name, value) => variables.set(name, value) },
			...(allowDefaultPush ? { allowDefaultPush } : {}),
		})(
			{} as never,
			{ id: "abcdef12-0000-4000-8000-000000000002" } as never,
			new AbortController().signal,
		);
	// The edge says "allow"; this computer never said so: guard on.
	await workspace()();
	expect(variables.get("YTIMESY_ALLOW_DEFAULT_PUSH")).toBe("0");
	await workspace(() => false)();
	expect(variables.get("YTIMESY_ALLOW_DEFAULT_PUSH")).toBe("0");
	// The user turned the guard off for this folder in the app.
	await workspace((folder) => folder === cwd)();
	expect(variables.get("YTIMESY_ALLOW_DEFAULT_PUSH")).toBe("1");
});
