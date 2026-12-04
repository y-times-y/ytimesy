import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { MANAGED_GIT_BOT } from "#/domain/managed-git-bot";
import {
	deviceApiTurnWorkspace,
	ensureChatWorktree,
	localTurnCommit,
} from "./device-workspace";

let base: string;
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const SESSION = "abcdef12-0000-4000-8000-0000000000bb";
const allowAll = { allowed: () => true, confirmed: false };
const MB = 1024 * 1024;

/** A computer whose git has the given global config, with a plain folder picked. */
function plainFolder(identity = "") {
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-setup-")));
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
	const folder = path.join(base, "notes");
	fs.mkdirSync(folder);
	fs.writeFileSync(path.join(folder, "a.txt"), "a\n");
	const git = (cwd: string, ...args: string[]) =>
		execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
	return { folder, env, git };
}

it("sets git up in a picked folder that is not a repository, with one notice naming only the folder", async () => {
	const { folder, env, git } = plainFolder(
		"[user]\n\tname = Ada\n\temail = ada@example.com\n",
	);
	fs.mkdirSync(path.join(folder, "node_modules", "dep"), { recursive: true });
	fs.writeFileSync(path.join(folder, "node_modules", "dep", "i.js"), "x");
	fs.mkdirSync(path.join(folder, "web", "node_modules"), { recursive: true });
	fs.writeFileSync(path.join(folder, "web", "node_modules", "j.js"), "x");
	fs.writeFileSync(path.join(folder, ".gitignore"), "secret.txt\n");
	fs.writeFileSync(path.join(folder, "secret.txt"), "s");
	const tree = await ensureChatWorktree(folder, SESSION, env, allowAll);
	expect(tree.gitSetupNotice).toBe(
		"This folder (notes) was not a git repository, so I set one up here (git init and a first commit).",
	);
	expect(tree.gitSetupNotice).not.toContain(base);
	const files = git(folder, "ls-tree", "-r", "--name-only", "HEAD").split("\n");
	expect(files.sort()).toEqual([".gitignore", "a.txt"]);
	expect(git(folder, "log", "-1", "--format=%an <%ae>")).toBe(
		"Ada <ada@example.com>",
	);
	expect(fs.existsSync(path.join(tree.directory, ".git"))).toBe(true);
	// Idempotent: the next turn finds a repository and says nothing.
	const again = await ensureChatWorktree(folder, SESSION, env, allowAll);
	expect(again.gitSetupNotice).toBeUndefined();
});

it("uses a fallback identity for that repository only, never global config", async () => {
	const { folder, env, git } = plainFolder("");
	await ensureChatWorktree(folder, SESSION, env, allowAll);
	expect(git(folder, "log", "-1", "--format=%an <%ae>")).toBe(
		`${MANAGED_GIT_BOT.name} <${MANAGED_GIT_BOT.email}>`,
	);
	expect(fs.readFileSync(path.join(base, "gitconfig"), "utf8")).toBe("");
	expect(
		fs.readFileSync(path.join(folder, ".git", "config"), "utf8"),
	).not.toContain("[user]");
});

it("sets git up in an empty folder", async () => {
	const { env } = plainFolder("");
	const folder = path.join(base, "empty");
	fs.mkdirSync(folder);
	const tree = await ensureChatWorktree(folder, SESSION, env, allowAll);
	expect(tree.gitSetupNotice).toContain("(empty)");
});

it("does not set git up without the option, or in a folder the device did not allow", async () => {
	const { folder, env } = plainFolder();
	await expect(ensureChatWorktree(folder, SESSION, env)).rejects.toThrow(
		"is not a git repository",
	);
	await expect(
		ensureChatWorktree(folder, SESSION, env, {
			allowed: () => false,
			confirmed: true,
		}),
	).rejects.toThrow(/did not pick/);
	expect(fs.existsSync(path.join(folder, ".git"))).toBe(false);
});

it("never sets git up in the home directory or the filesystem root", async () => {
	const { folder, env } = plainFolder();
	await expect(
		ensureChatWorktree(
			folder,
			SESSION,
			{ ...env, HOME: folder, USERPROFILE: folder },
			{ allowed: () => true, confirmed: true },
		),
	).rejects.toThrow(/home folder/);
	await expect(
		ensureChatWorktree(path.parse(folder).root, SESSION, env, {
			allowed: () => true,
			confirmed: true,
		}),
	).rejects.toThrow(/root/);
	expect(fs.existsSync(path.join(folder, ".git"))).toBe(false);
});

it("leaves a folder inside another repository to the existing refusal", async () => {
	const { folder, env, git } = plainFolder();
	git(folder, "init", "--quiet");
	const inner = path.join(folder, "pkg");
	fs.mkdirSync(inner);
	await expect(
		ensureChatWorktree(inner, SESSION, env, allowAll),
	).rejects.toThrow(`Pick the top folder of the repository: ${folder}`);
	expect(fs.existsSync(path.join(inner, ".git"))).toBe(false);
});

it("asks for confirmation instead of committing a large folder, then proceeds on the confirm", async () => {
	const { folder, env } = plainFolder();
	for (let i = 0; i < 2001; i++)
		fs.writeFileSync(path.join(folder, `f${i}.txt`), "x");
	const failure = await ensureChatWorktree(folder, SESSION, env, allowAll).then(
		() => null,
		(error: Error) => error,
	);
	expect(failure?.message).toContain("confirm git setup");
	expect(failure?.message).toContain("notes");
	expect(failure?.message).not.toContain(base);
	expect(failure?.message.split("\n")).toHaveLength(1);
	// Nothing is left behind, so a re-send is not stuck on a half-made repository.
	expect(fs.existsSync(path.join(folder, ".git"))).toBe(false);
	const tree = await ensureChatWorktree(folder, SESSION, env, {
		allowed: () => true,
		confirmed: true,
	});
	expect(tree.gitSetupNotice).toContain("set one up here");
});

it("counts one file over 50 MB as large, but not node_modules or ignored files", async () => {
	const { folder, env } = plainFolder();
	fs.mkdirSync(path.join(folder, "node_modules"));
	fs.writeFileSync(
		path.join(folder, "node_modules", "huge.bin"),
		Buffer.alloc(51 * MB),
	);
	fs.writeFileSync(path.join(folder, ".gitignore"), "ignored.bin\n");
	fs.writeFileSync(path.join(folder, "ignored.bin"), Buffer.alloc(51 * MB));
	await expect(
		ensureChatWorktree(folder, SESSION, env, allowAll),
	).resolves.toBeTruthy();
	const other = path.join(base, "big");
	fs.mkdirSync(other);
	fs.writeFileSync(path.join(other, "data.bin"), Buffer.alloc(51 * MB));
	await expect(
		ensureChatWorktree(other, SESSION, env, allowAll),
	).rejects.toThrow("confirm git setup");
});

it("reads the confirmation from the chat's last message in a device turn", async () => {
	const { folder, env } = plainFolder();
	for (let i = 0; i < 2001; i++)
		fs.writeFileSync(path.join(folder, `f${i}.txt`), "x");
	const workspace = (text: string) =>
		deviceApiTurnWorkspace({
			session: {
				port: async () => ({ folder }),
				history: async () => ({
					items: [],
					messages: [
						{ role: "user", content: "hi" },
						{ role: "user", content: [{ type: "text", text }] },
					],
				}),
			} as never,
			allowed: () => true,
			env,
		})({} as never, { id: SESSION } as never, new AbortController().signal)();
	await expect(workspace("go ahead")).rejects.toThrow("confirm git setup");
	const ready = await workspace("  Confirm git setup. ");
	expect((ready as { gitSetupNotice?: string }).gitSetupNotice).toContain(
		"set one up",
	);
});

it("reports the setup in the turn's commit notice even when the turn changed nothing", async () => {
	const { folder, env, git } = plainFolder();
	git(folder, "init", "--quiet");
	git(folder, "add", ".");
	git(
		folder,
		"-c",
		"user.name=S",
		"-c",
		"user.email=s@example.com",
		"commit",
		"--quiet",
		"-m",
		"first",
	);
	const none = await localTurnCommit(env)(
		{ cwd: folder, gitSetupNotice: "Set up." } as never,
		"Nothing",
	);
	expect(none?.notice).toBe("Set up.");
	fs.writeFileSync(path.join(folder, "n.txt"), "n");
	const changed = await localTurnCommit(env)(
		{ cwd: folder, gitSetupNotice: "Set up." } as never,
		"Add n",
	);
	expect(changed?.notice?.startsWith("Set up. Committed on")).toBe(true);
});
