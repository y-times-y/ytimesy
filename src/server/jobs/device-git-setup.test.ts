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
	base = fs.realpathSync.native(
		fs.mkdtempSync(path.join(os.tmpdir(), "yt-setup-")),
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

it("runs a large non-project folder in place: no git, no worktree, one notice; confirmed still sets git up", async () => {
	const { folder, env } = plainFolder();
	for (let i = 0; i < 2001; i++)
		fs.writeFileSync(path.join(folder, `f${i}.txt`), "x");
	const tree = await ensureChatWorktree(folder, SESSION, env, allowAll);
	expect(tree.inPlace).toBe(true);
	expect(tree.directory).toBe(folder);
	expect(tree.repository).toBe(folder);
	expect(tree.branch).toBe("");
	expect(tree.gitSetupNotice).toBe("No git here, so changes are not tracked.");
	expect(fs.existsSync(path.join(folder, ".git"))).toBe(false);
	expect(fs.existsSync(path.join(base, ".ytimesy-worktrees"))).toBe(false);
	// Second turn: still in place, and the notice is not said again.
	const again = await ensureChatWorktree(folder, SESSION, env, {
		...allowAll,
		firstTurn: false,
	});
	expect(again.inPlace).toBe(true);
	expect(again.gitSetupNotice).toBeUndefined();
	const sent = await ensureChatWorktree(folder, SESSION, env, {
		allowed: () => true,
		confirmed: true,
	});
	expect(sent.inPlace).toBeUndefined();
	expect(sent.gitSetupNotice).toContain("set one up here");
});

it("a small non-project folder still gets git", async () => {
	const { folder, env } = plainFolder();
	const tree = await ensureChatWorktree(folder, SESSION, env, allowAll);
	expect(tree.inPlace).toBeUndefined();
	expect(tree.gitSetupNotice).toContain("set one up here");
});

it("the turn's commit step does nothing for a chat in place", async () => {
	const { folder, env } = plainFolder();
	for (let i = 0; i < 2001; i++)
		fs.writeFileSync(path.join(folder, `f${i}.txt`), "x");
	const tree = await ensureChatWorktree(folder, SESSION, env, allowAll);
	const workspace = {
		cwd: tree.directory,
		inPlace: true,
		...(tree.gitSetupNotice ? { gitSetupNotice: tree.gitSetupNotice } : {}),
	} as never;
	const first = await localTurnCommit(env)(workspace, "Do it");
	expect(first).toEqual({ notice: "No git here, so changes are not tracked." });
	fs.writeFileSync(path.join(folder, "new.txt"), "n");
	const later = await localTurnCommit(env)(
		{ cwd: folder, inPlace: true } as never,
		"Again",
	);
	expect(later).toBeUndefined();
	expect(fs.existsSync(path.join(folder, ".git"))).toBe(false);
});

it("sets up a project folder over 2000 files with no confirmation", async () => {
	const { folder, env, git } = plainFolder();
	fs.writeFileSync(path.join(folder, "package.json"), "{}");
	for (let i = 0; i < 2500; i++)
		fs.writeFileSync(path.join(folder, `f${i}.txt`), "");
	const tree = await ensureChatWorktree(folder, SESSION, env, allowAll);
	expect(tree.gitSetupNotice).toContain("set one up here");
	expect(git(folder, "ls-files").split("\n").length).toBeGreaterThan(2500);
});

it("recognises project markers, including *.xcodeproj", async () => {
	for (const marker of [
		"Cargo.toml",
		"go.mod",
		"Makefile",
		"App.xcodeproj",
		"x.sln",
		"y.csproj",
	]) {
		const { folder, env } = plainFolder();
		fs.writeFileSync(path.join(folder, marker), "");
		for (let i = 0; i < 2001; i++)
			fs.writeFileSync(path.join(folder, `f${i}.txt`), "");
		await expect(
			ensureChatWorktree(folder, SESSION, env, allowAll),
		).resolves.toBeTruthy();
		fs.rmSync(base, { recursive: true, force: true });
	}
	// Twelve thousand files: slow on Windows.
}, 120_000);

it("writes default ignores to .git/info/exclude, never .gitignore", async () => {
	const { folder, env, git } = plainFolder();
	fs.writeFileSync(path.join(folder, "package.json"), "{}");
	for (const dir of ["dist", ".venv", "target", "__pycache__"]) {
		fs.mkdirSync(path.join(folder, dir));
		fs.writeFileSync(path.join(folder, dir, "o.txt"), "x");
	}
	await ensureChatWorktree(folder, SESSION, env, allowAll);
	const exclude = fs.readFileSync(
		path.join(folder, ".git", "info", "exclude"),
		"utf8",
	);
	for (const name of [
		"node_modules",
		".venv",
		"venv",
		"__pycache__",
		"dist",
		"build",
		"target",
		".next",
		".cache",
		".turbo",
		".gradle",
	])
		expect(exclude).toContain(name);
	expect(fs.existsSync(path.join(folder, ".gitignore"))).toBe(false);
	const files = git(folder, "ls-tree", "-r", "--name-only", "HEAD").split("\n");
	expect(files.sort()).toEqual(["a.txt", "package.json"]);
});

it("leaves a file over 50 MB out of a project's first commit and says how many", async () => {
	const { folder, env, git } = plainFolder();
	fs.writeFileSync(path.join(folder, "package.json"), "{}");
	fs.writeFileSync(path.join(folder, "big.bin"), "");
	fs.truncateSync(path.join(folder, "big.bin"), 60 * MB);
	const tree = await ensureChatWorktree(folder, SESSION, env, allowAll);
	expect(tree.gitSetupNotice).toContain(
		"1 large file was left out of the first commit.",
	);
	expect(tree.gitSetupNotice).not.toContain(base);
	const files = git(folder, "ls-tree", "-r", "--name-only", "HEAD").split("\n");
	expect(files).not.toContain("big.bin");
	expect(files).toContain("package.json");
});

it("refuses a project folder over the higher limits with one plain line", async () => {
	const { folder, env } = plainFolder();
	fs.writeFileSync(path.join(folder, "package.json"), "{}");
	for (let i = 0; i < 20001; i++)
		fs.writeFileSync(path.join(folder, `f${i}.txt`), "");
	await expect(
		ensureChatWorktree(folder, SESSION, env, allowAll),
	).rejects.toThrow(
		"notes is very large (over 20000 files). Add a .gitignore for build output and try again.",
	);
	expect(fs.existsSync(path.join(folder, ".git"))).toBe(false);
}, 120_000);

it("runs a personal folder in place (no git), but a subfolder of it gets git", async () => {
	const { env } = plainFolder();
	for (const name of ["Documents", "Downloads", "Desktop"]) {
		const personal = path.join(base, name);
		fs.mkdirSync(personal);
		fs.writeFileSync(path.join(personal, "a.txt"), "a");
		const tree = await ensureChatWorktree(personal, SESSION, env, {
			allowed: () => true,
			confirmed: true,
		});
		expect(tree.inPlace).toBe(true);
		expect(tree.directory).toBe(personal);
		expect(fs.existsSync(path.join(personal, ".git"))).toBe(false);
	}
	expect(fs.existsSync(path.join(base, ".ytimesy-worktrees"))).toBe(false);
	const sub = path.join(base, "Documents", "myapp");
	fs.mkdirSync(sub);
	const made = await ensureChatWorktree(sub, SESSION, env, allowAll);
	expect(made.inPlace).toBeUndefined();
	expect(fs.existsSync(path.join(sub, ".git"))).toBe(true);
});

it("counts one file over 50 MB in a non-project folder as large, but not node_modules or ignored files", async () => {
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
	).resolves.toMatchObject({ inPlace: true });
});

it("reads the confirmation from the chat's last message in a device turn", async () => {
	const { folder, env } = plainFolder();
	for (let i = 0; i < 2001; i++)
		fs.writeFileSync(path.join(folder, `f${i}.txt`), "x");
	const workspace = (text: string, sentBy: string) =>
		deviceApiTurnWorkspace({
			session: {
				port: async () => ({ folder }),
				history: async () => ({
					items: [
						{ kind: "userMessage", id: "1", text: "hi", sentBy: "person" },
						{ kind: "userMessage", id: "2", text, sentBy },
					],
					messages: [
						{ role: "user", content: "hi" },
						{ role: "user", content: [{ type: "text", text }] },
					],
				}),
			} as never,
			allowed: () => true,
			env,
		})({} as never, { id: SESSION } as never, new AbortController().signal)();
	expect(await workspace("go ahead", "person")).toMatchObject({
		inPlace: true,
	});
	// Another agent's same words set nothing up.
	expect(await workspace("Confirm git setup", "super-agent")).toMatchObject({
		inPlace: true,
	});
	const ready = await workspace("  Confirm git setup. ", "person");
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

it("makes the first commit in a repository that has none yet, so its first message runs", async () => {
	const { folder, env, git } = plainFolder(
		"[user]\n\tname = Ada\n\temail = ada@example.com\n",
	);
	git(folder, "init", "--quiet", "-b", "trunk");
	git(folder, "remote", "add", "origin", "https://github.com/ada/notes.git");
	fs.writeFileSync(path.join(folder, ".env"), "TOKEN=1\n");
	const tree = await ensureChatWorktree(folder, SESSION, env, allowAll);
	expect(tree.gitSetupNotice).toBe(
		"This folder (notes) had no commits yet, so I made the first one.",
	);
	expect(tree.inPlace).toBeUndefined();
	expect(fs.readFileSync(path.join(tree.directory, "a.txt"), "utf8")).toBe(
		"a\n",
	);
	expect(git(folder, "ls-tree", "-r", "--name-only", "HEAD")).toBe("a.txt");
	// The person's own repository: their branch and remote stay as they were.
	expect(git(folder, "symbolic-ref", "--short", "HEAD")).toBe("trunk");
	expect(git(folder, "remote")).toBe("origin");
	expect(git(folder, "rev-list", "--count", "HEAD")).toBe("1");
	const again = await ensureChatWorktree(folder, SESSION, env, allowAll);
	expect(again.gitSetupNotice).toBeUndefined();
});

it("leaves a repository with no commits exactly as it was when the first commit fails", async () => {
	const { folder, env, git } = plainFolder("");
	git(folder, "init", "--quiet");
	fs.writeFileSync(path.join(folder, "package.json"), "{}");
	fs.writeFileSync(path.join(folder, "staged.txt"), "s\n");
	git(folder, "add", "staged.txt");
	const hook = path.join(folder, ".git", "hooks", "pre-commit");
	fs.mkdirSync(path.dirname(hook), { recursive: true });
	fs.writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
	const exclude = path.join(folder, ".git", "info", "exclude");
	const before = fs.existsSync(exclude) ? fs.readFileSync(exclude, "utf8") : "";
	await expect(
		ensureChatWorktree(folder, SESSION, env, allowAll),
	).rejects.toThrow(/Make one commit in notes/);
	expect(git(folder, "diff", "--cached", "--name-only")).toBe("staged.txt");
	expect(fs.existsSync(hook)).toBe(true);
	expect(fs.existsSync(exclude) ? fs.readFileSync(exclude, "utf8") : "").toBe(
		before,
	);
});

it("does not commit for the person when the repository has commits elsewhere, or the folder was not picked", async () => {
	const { folder, env, git } = plainFolder("");
	git(folder, "init", "--quiet");
	await expect(
		ensureChatWorktree(folder, SESSION, env, {
			allowed: () => false,
			confirmed: true,
		}),
	).rejects.toThrow(/did not pick/);
	git(folder, "add", ".");
	git(
		folder,
		"-c",
		"user.name=t",
		"-c",
		"user.email=t@example.test",
		"commit",
		"-qm",
		"one",
	);
	git(folder, "checkout", "-q", "--orphan", "fresh");
	await expect(
		ensureChatWorktree(folder, SESSION, env, allowAll),
	).rejects.toThrow(/Make one commit in notes/);
	expect(git(folder, "symbolic-ref", "--short", "HEAD")).toBe("fresh");
});

it("makes one first commit when several chats start at once in a new repository", async () => {
	const { folder, env, git } = plainFolder("");
	git(folder, "init", "--quiet");
	const trees = await Promise.all(
		["1", "2", "3"].map((n) =>
			ensureChatWorktree(
				folder,
				`${n}bcdef12-0000-4000-8000-0000000000bb`,
				env,
				allowAll,
			),
		),
	);
	expect(new Set(trees.map((tree) => tree.directory)).size).toBe(3);
	expect(git(folder, "rev-list", "--count", "HEAD")).toBe("1");
	expect(trees.filter((tree) => tree.gitSetupNotice)).toHaveLength(1);
});
