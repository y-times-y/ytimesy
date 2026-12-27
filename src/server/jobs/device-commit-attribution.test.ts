import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import {
	MANAGED_GIT_BOT,
	MANAGED_GIT_TRAILER,
	parseCommitAuthor,
} from "#/domain/managed-git-bot";
import { ensureChatWorktree, localTurnCommit } from "./device-workspace";

let base: string;
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const BOT = `${MANAGED_GIT_BOT.name} <${MANAGED_GIT_BOT.email}>`;
const ADA = "[user]\n\tname = Ada\n\temail = ada@example.com\n";
const CONNECTED = {
	name: "Ada Lovelace",
	email: "1+ada@users.noreply.github.com",
};
const CONNECTED_TEXT = `${CONNECTED.name} <${CONNECTED.email}>`;
const SESSION = "abcdef12-0000-4000-8000-0000000000dd";

type Git = (...args: string[]) => string;

/** A computer whose git has the given global config, with one repository. */
function computer(identity: string) {
	base = fs.realpathSync.native(
		fs.mkdtempSync(path.join(os.tmpdir(), "yt-attr-")),
	);
	fs.writeFileSync(path.join(base, "gitconfig"), identity);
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
		"EMAIL",
	])
		delete env[key];
	const cwd = path.join(base, "app");
	fs.mkdirSync(cwd);
	const gitIn =
		(dir: string): Git =>
		(...args) =>
			execFileSync("git", args, { cwd: dir, env, encoding: "utf8" }).trim();
	const git = gitIn(cwd);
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
	return { cwd, env, git, gitIn };
}

const who = (git: Git, rev = "HEAD") =>
	git("log", "-1", "--format=%an <%ae>|%cn <%ce>", rev).split("|");
const trailers = (git: Git, rev = "HEAD") =>
	git("log", "-1", "--format=%(trailers:key=Co-authored-by,valueonly)", rev)
		.split("\n")
		.filter(Boolean);
const trailerCount = (git: Git, rev = "HEAD") =>
	git("log", "-1", "--format=%B", rev).split(MANAGED_GIT_TRAILER).length - 1;

it("the user's git identity is the author, the bot the committer, with the bot trailer once", async () => {
	const { cwd, env, git } = computer(ADA);
	fs.writeFileSync(path.join(cwd, "a.txt"), "a\n");
	await localTurnCommit(env)({ cwd } as never, "Add a");
	expect(who(git)).toEqual(["Ada <ada@example.com>", BOT]);
	expect(trailers(git)).toEqual([BOT]);
	expect(trailerCount(git)).toBe(1);
});

it("with no identity anywhere the bot authors, and the trailer is still there once", async () => {
	const { cwd, env, git } = computer("");
	fs.writeFileSync(path.join(cwd, "a.txt"), "a\n");
	await localTurnCommit(env)({ cwd } as never, "Add a");
	expect(who(git)).toEqual([BOT, BOT]);
	expect(trailerCount(git)).toBe(1);
});

it("the connected GitHub identity wins over the computer's git config", async () => {
	const { cwd, env, git } = computer(ADA);
	fs.writeFileSync(path.join(cwd, "a.txt"), "a\n");
	await localTurnCommit(env, async () => CONNECTED)({ cwd } as never, "Add a");
	expect(who(git)).toEqual([CONNECTED_TEXT, BOT]);
	expect(trailers(git)).toEqual([BOT]);
});

it("a connected identity that cannot be fetched falls back to git config", async () => {
	const { cwd, env, git } = computer(ADA);
	fs.writeFileSync(path.join(cwd, "a.txt"), "a\n");
	await localTurnCommit(env, async () => {
		throw new Error("offline");
	})({ cwd } as never, "Add a");
	expect(who(git)[0]).toBe("Ada <ada@example.com>");
});

it("repeated turns each carry the trailer exactly once and earlier commits are never rewritten", async () => {
	const { cwd, env, git } = computer(ADA);
	const commit = localTurnCommit(env, async () => CONNECTED);
	fs.writeFileSync(path.join(cwd, "a.txt"), "1\n");
	await commit({ cwd } as never, "Turn one");
	const first = git("rev-parse", "HEAD");
	fs.writeFileSync(path.join(cwd, "a.txt"), "2\n");
	// A title that already carries the trailer does not get it twice.
	await commit({ cwd } as never, `Turn two\n\n${MANAGED_GIT_TRAILER}`);
	fs.writeFileSync(path.join(cwd, "b.txt"), "3\n");
	await commit({ cwd } as never, "Turn three");
	expect(git("rev-parse", "HEAD~2")).toBe(first);
	for (const rev of ["HEAD", "HEAD~1", "HEAD~2"]) {
		expect(trailers(git, rev)).toEqual([BOT]);
		expect(trailerCount(git, rev)).toBe(1);
	}
});

it("the repository's config, the global config and the hooks are untouched", async () => {
	const { cwd, env, git } = computer(ADA);
	const local = path.join(cwd, ".git", "config");
	const hooks = () => fs.readdirSync(path.join(cwd, ".git", "hooks")).sort();
	const before = {
		local: fs.readFileSync(local, "utf8"),
		global: fs.readFileSync(path.join(base, "gitconfig"), "utf8"),
		hooks: hooks(),
	};
	fs.writeFileSync(path.join(cwd, "a.txt"), "a\n");
	await localTurnCommit(env, async () => CONNECTED)({ cwd } as never, "Add a");
	expect(fs.readFileSync(local, "utf8")).toBe(before.local);
	expect(fs.readFileSync(path.join(base, "gitconfig"), "utf8")).toBe(
		before.global,
	);
	expect(hooks()).toEqual(before.hooks);
	expect(git("config", "--get", "user.name")).toBe("Ada");
});

it("the initial commit of git setup follows the same rule", async () => {
	const { env, gitIn } = computer(ADA);
	const folder = path.join(base, "notes");
	fs.mkdirSync(folder);
	fs.writeFileSync(path.join(folder, "n.txt"), "n\n");
	await ensureChatWorktree(folder, SESSION, env, {
		allowed: () => true,
		confirmed: false,
		commitAuthor: async () => CONNECTED,
	});
	const git = gitIn(folder);
	expect(who(git)).toEqual([CONNECTED_TEXT, BOT]);
	expect(trailerCount(git)).toBe(1);
	expect(
		fs.readFileSync(path.join(folder, ".git", "config"), "utf8"),
	).not.toContain("[user]");
});

it("the initial commit with no identity at all is the bot's", async () => {
	const { env, gitIn } = computer("");
	const folder = path.join(base, "notes");
	fs.mkdirSync(folder);
	await ensureChatWorktree(folder, SESSION, env, {
		allowed: () => true,
		confirmed: false,
	});
	const git = gitIn(folder);
	expect(who(git)).toEqual([BOT, BOT]);
	expect(trailerCount(git)).toBe(1);
});

it("the commit of the chat's work in its worktree (before moving to the cloud) follows the rule", async () => {
	const { cwd: folder, env, gitIn } = computer(ADA);
	const tree = await ensureChatWorktree(folder, SESSION, env, {
		allowed: () => true,
		confirmed: false,
	});
	fs.writeFileSync(path.join(tree.directory, "work.txt"), "work\n");
	await localTurnCommit(env, async () => CONNECTED)(
		{ cwd: tree.directory } as never,
		"Work from this computer before moving to the cloud",
	);
	const git = gitIn(tree.directory);
	expect(who(git)).toEqual([CONNECTED_TEXT, BOT]);
	expect(trailerCount(git)).toBe(1);
});

it("parses a delivered identity defensively, keeping only name and email", () => {
	expect(parseCommitAuthor(CONNECTED)).toEqual(CONNECTED);
	expect(parseCommitAuthor(null)).toBeNull();
	expect(parseCommitAuthor({ name: "A", email: "" })).toBeNull();
	expect(parseCommitAuthor({ name: "A\n<x>", email: "a@b.c" })).toBeNull();
	expect(
		parseCommitAuthor({ name: "A", email: "a@b.c", token: "secret" }),
	).toEqual({ name: "A", email: "a@b.c" });
});
