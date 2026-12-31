import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import {
	FOLDER_ACCESS_MESSAGE,
	FOLDER_SLOW_MESSAGE,
	FOLDER_STOPPED_MESSAGE,
	FOLDER_UNOPENED_MESSAGE,
} from "#/domain/folder-access";
import { MANAGED_GIT_BOT } from "#/domain/managed-git-bot";
import {
	adoptCloudBranch,
	assertFolderAccess,
	deviceApiTurnWorkspace,
	ensureChatWorktree,
	FolderAccessBlocked,
	FolderTooSlow,
	folderRepository,
	GitTimedOut,
	git,
	localTurnCommit,
	pushApprovedLocally,
	pushChatBranch,
	remoteForRepository,
} from "./device-workspace";
import { forkLocalWorktree } from "./local-workspace-machines";

let base: string;
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

/** A repository on a computer whose git may have no name or email. */
function computer(identity: string) {
	base = fs.realpathSync.native(
		fs.mkdtempSync(path.join(os.tmpdir(), "yt-commit-")),
	);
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
		`${MANAGED_GIT_BOT.name} <${MANAGED_GIT_BOT.email}>`,
	);
	expect(git("show", "--name-only", "--format=")).toBe("hello.txt");
});

it("names the branch in its notice, not the worktree's folder (a long temporary path read as noise)", async () => {
	const { cwd, env } = computer("");
	const result = await localTurnCommit(env)({ cwd } as never, "Add hello.txt");
	expect(result?.notice).toBe(
		"Committed on main on this computer; not pushed.",
	);
	expect(result?.notice).not.toContain(cwd);
});

it("reports what the turn changed: adds, edits, deletes, renames, binary", async () => {
	const { cwd, env, git } = computer("");
	fs.writeFileSync(path.join(cwd, "old.txt"), "one\ntwo\nthree\nfour\n");
	fs.writeFileSync(path.join(cwd, "gone.txt"), "bye\n");
	git("add", ".");
	git(
		"-c",
		"user.name=S",
		"-c",
		"user.email=s@e.com",
		"commit",
		"-q",
		"-m",
		"more",
	);
	fs.mkdirSync(path.join(cwd, "src"));
	fs.writeFileSync(path.join(cwd, "src/new.ts"), "export {};\n");
	fs.appendFileSync(path.join(cwd, "README.md"), "more\n");
	fs.renameSync(path.join(cwd, "old.txt"), path.join(cwd, "renamed.txt"));
	fs.rmSync(path.join(cwd, "gone.txt"));
	fs.writeFileSync(path.join(cwd, "pic.bin"), Buffer.from([0, 1, 2, 0, 255]));
	const result = await localTurnCommit(env)({ cwd } as never, "Work");
	const by = new Map(result?.changes?.map((c) => [c.path, c]));
	expect(by.get("src/new.ts")).toMatchObject({
		change: "add",
		additions: 1,
		deletions: 0,
	});
	expect(by.get("src/new.ts")?.preview).toContain("+export {};");
	expect(by.get("README.md")).toMatchObject({ change: "update", additions: 1 });
	expect(by.get("gone.txt")).toMatchObject({ change: "delete", deletions: 1 });
	expect(by.get("renamed.txt")).toMatchObject({ change: "update" });
	expect(by.has("old.txt")).toBe(false);
	expect(by.get("pic.bin")).toMatchObject({
		change: "add",
		additions: 0,
		deletions: 0,
		preview: null,
	});
});

it("caps a file's preview and the turn's total", async () => {
	const { cwd, env } = computer("");
	fs.writeFileSync(
		path.join(cwd, "big.txt"),
		`${"x".repeat(99)}\n`.repeat(1500),
	);
	for (let i = 0; i < 8; i++)
		fs.writeFileSync(
			path.join(cwd, `f${i}.txt`),
			`${"y".repeat(79)}\n`.repeat(700),
		);
	const result = await localTurnCommit(env)({ cwd } as never, "Big");
	const big = result?.changes?.find((c) => c.path === "big.txt");
	expect(big?.additions).toBe(1500);
	// Its first part, within the file's cap.
	expect(big?.preview).toContain("+xxx");
	expect(big?.preview?.length).toBeLessThanOrEqual(60 * 1024);
	const total = (result?.changes ?? []).reduce(
		(n, c) => n + (c.preview?.length ?? 0),
		0,
	);
	expect(total).toBeLessThanOrEqual(400 * 1024);
	expect(result?.changes?.some((c) => c.preview === null)).toBe(true);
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
		`[url "${remote.replaceAll("\\", "/")}"]\n\tinsteadOf = https://github.com/acme/app.git\n`,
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

it("runs a side chat of a local chat in Main's own worktree, not a copy of its own", async () => {
	const { cwd, env } = computer("");
	const main = "abcdef12-0000-4000-8000-0000000000aa";
	const mainTree = await ensureChatWorktree(cwd, main, env);
	const turnWorkspace = (owner: object) =>
		deviceApiTurnWorkspace({
			session: { port: async () => ({ folder: cwd }) } as never,
			allowed: () => true,
			env,
		})({} as never, owner as never, new AbortController().signal)();
	const side = await turnWorkspace({
		id: "bbbbbb12-0000-4000-8000-0000000000bb",
		parentSessionId: main,
		taskPlacement: "shared",
	});
	expect(side.cwd).toBe(mainTree.directory);
	// Main's worktree is not there yet (Main has not run): the side chat gets its own.
	const early = await turnWorkspace({
		id: "cccccc12-0000-4000-8000-0000000000cc",
		parentSessionId: "dddddd12-0000-4000-8000-0000000000dd",
		taskPlacement: "shared",
	});
	expect(early.cwd).not.toBe(mainTree.directory);
});

it("gives two simultaneous writer helpers of one local chat their own worktrees, apart from each other and from the lead's", async () => {
	const { cwd, env, git } = computer("");
	const lead = "abcdef12-0000-4000-8000-0000000000aa";
	const leadTree = await ensureChatWorktree(cwd, lead, env);
	// The lead has uncommitted work of its own.
	fs.writeFileSync(path.join(leadTree.directory, "lead.txt"), "lead\n");
	const forkA = forkLocalWorktree(
		leadTree.directory,
		"ytimesy-ag-aaaa1111",
		env,
	);
	const forkB = forkLocalWorktree(
		leadTree.directory,
		"ytimesy-ag-bbbb2222",
		env,
	);
	const turnWorkspace = (owner: object) =>
		deviceApiTurnWorkspace({
			session: { port: async () => ({ folder: cwd }) } as never,
			allowed: () => true,
			env,
		})({} as never, owner as never, new AbortController().signal)();
	const owner = (id: string, fork: { vm: string }, placement = "fresh") => ({
		id,
		parentSessionId: lead,
		taskPlacement: placement,
		providerRef: fork.vm,
	});
	// Run at the same time, as two helpers of one lead do.
	const [a, b, reader] = await Promise.all([
		turnWorkspace(owner("aaaa1111-0000-4000-8000-000000000001", forkA)),
		turnWorkspace(owner("bbbb2222-0000-4000-8000-000000000002", forkB)),
		turnWorkspace({
			id: "cccc3333-0000-4000-8000-000000000003",
			parentSessionId: lead,
			taskPlacement: "shared",
		}),
	]);
	expect(new Set([a.cwd, b.cwd, leadTree.directory]).size).toBe(3);
	// A reader shares the lead's checkout; a writer never does.
	expect(reader.cwd).toBe(leadTree.directory);
	// Each writer starts from the lead's work as it is now.
	for (const tree of [a.cwd, b.cwd])
		expect(fs.readFileSync(path.join(tree, "lead.txt"), "utf8")).toBe("lead\n");
	// Writing and committing in one touches neither the other nor the lead.
	fs.writeFileSync(path.join(a.cwd, "from-a.txt"), "a\n");
	fs.writeFileSync(path.join(b.cwd, "from-b.txt"), "b\n");
	execFileSync("git", ["add", "."], { cwd: a.cwd, env });
	// An identity of its own: this computer's git has none (a CI runner has no
	// user and host to guess one from).
	execFileSync(
		"git",
		[
			"-c",
			"user.name=Writer",
			"-c",
			"user.email=writer@example.com",
			"commit",
			"--quiet",
			"-m",
			"a",
		],
		{ cwd: a.cwd, env },
	);
	expect(fs.existsSync(path.join(b.cwd, "from-a.txt"))).toBe(false);
	expect(fs.existsSync(path.join(a.cwd, "from-b.txt"))).toBe(false);
	for (const name of ["from-a.txt", "from-b.txt"])
		expect(fs.existsSync(path.join(leadTree.directory, name))).toBe(false);
	// Three branches: the lead's and one per writer; the user's checkout is untouched.
	const branches = git("branch", "--format=%(refname:short)");
	expect(branches).toContain("ytimesy/local-ytimesy-ag-aaaa1111");
	expect(branches).toContain("ytimesy/local-ytimesy-ag-bbbb2222");
	expect(git("branch", "--show-current")).toBe("main");
	expect(fs.existsSync(path.join(cwd, "lead.txt"))).toBe(false);
	expect(fs.existsSync(path.join(cwd, "from-a.txt"))).toBe(false);
});

it("refuses a writer helper whose copy is not on this computer, rather than run in the lead's checkout", async () => {
	const { cwd, env } = computer("");
	const lead = "abcdef12-0000-4000-8000-0000000000aa";
	await ensureChatWorktree(cwd, lead, env);
	await expect(
		deviceApiTurnWorkspace({
			session: { port: async () => ({ folder: cwd }) } as never,
			allowed: () => true,
			env,
		})(
			{} as never,
			{
				id: "dddd4444-0000-4000-8000-000000000004",
				parentSessionId: lead,
				taskPlacement: "fresh",
				providerRef: "local-dir:/somewhere/else/entirely",
			} as never,
			new AbortController().signal,
		)(),
	).rejects.toThrow(/not on this computer/);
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

/** A bare remote with a cloud chat's branch pushed to it by someone else. */
function cloudBranch(env: NodeJS.ProcessEnv, git: (...a: string[]) => string) {
	const remote = path.join(base, "remote.git");
	execFileSync("git", ["init", "--bare", "--quiet", remote], { env });
	git("remote", "add", "origin", remote);
	git("push", "--quiet", "origin", "main");
	const cloud = path.join(base, "cloud");
	execFileSync("git", ["clone", "--quiet", remote, cloud], { env });
	const cloudGit = (...args: string[]) =>
		execFileSync("git", args, { cwd: cloud, env, encoding: "utf8" }).trim();
	cloudGit("checkout", "--quiet", "-b", "ytimesy/cloud-chat");
	const commit = (file: string, text: string) => {
		fs.writeFileSync(path.join(cloud, file), text);
		cloudGit("add", ".");
		cloudGit(
			"-c",
			"user.name=Cloud",
			"-c",
			"user.email=c@e.com",
			"commit",
			"--quiet",
			"-m",
			file,
		);
		cloudGit("push", "--quiet", "origin", "ytimesy/cloud-chat");
		return cloudGit("rev-parse", "HEAD");
	};
	return { remote, commit };
}

it("moves a cloud chat to this computer: fetches its branch and makes the worktree on it", async () => {
	const { cwd, env, git } = computer("");
	fs.rmSync(path.join(cwd, "hello.txt"));
	const { commit } = cloudBranch(env, git);
	const tip = commit("cloud.txt", "from the cloud\n");
	const session = "abcdef12-0000-4000-8000-000000000000";
	const worktree = await adoptCloudBranch(
		cwd,
		session,
		"ytimesy/cloud-chat",
		{},
		env,
	);
	// The cloud's name is the chat's branch here too: no second name.
	expect(worktree.branch).toBe("ytimesy/cloud-chat");
	expect(
		fs.readFileSync(path.join(worktree.directory, "cloud.txt"), "utf8"),
	).toBe("from the cloud\n");
	const head = execFileSync("git", ["rev-parse", "HEAD"], {
		cwd: worktree.directory,
		env,
		encoding: "utf8",
	}).trim();
	expect(head).toBe(tip);
	// The user's own checkout is untouched.
	expect(git("rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
	expect(fs.existsSync(path.join(cwd, "cloud.txt"))).toBe(false);
});

it("refuses a cloud branch that is not on the remote instead of losing the work", async () => {
	const { cwd, env, git } = computer("");
	fs.rmSync(path.join(cwd, "hello.txt"));
	cloudBranch(env, git);
	await expect(
		adoptCloudBranch(
			cwd,
			"abcdef12-0000-4000-8000-000000000000",
			"ytimesy/never-pushed",
			{},
			env,
		),
	).rejects.toThrow(/not on the remote/);
});

it("brings a worktree from an earlier stay up to the cloud's work, and refuses when they diverged", async () => {
	const { cwd, env, git } = computer("");
	fs.rmSync(path.join(cwd, "hello.txt"));
	const { commit } = cloudBranch(env, git);
	commit("one.txt", "1\n");
	const session = "abcdef12-0000-4000-8000-000000000000";
	const first = await adoptCloudBranch(
		cwd,
		session,
		"ytimesy/cloud-chat",
		{},
		env,
	);
	const tip = commit("two.txt", "2\n");
	const again = await adoptCloudBranch(
		cwd,
		session,
		"ytimesy/cloud-chat",
		{},
		env,
	);
	expect(again.directory).toBe(first.directory);
	expect(fs.existsSync(path.join(again.directory, "two.txt"))).toBe(true);
	// Work made on the computer that the cloud branch does not have.
	fs.writeFileSync(path.join(again.directory, "local.txt"), "x\n");
	await localTurnCommit(env)({ cwd: again.directory } as never, "Local work");
	commit("three.txt", "3\n");
	await expect(
		adoptCloudBranch(cwd, session, "ytimesy/cloud-chat", {}, env),
	).rejects.toThrow(/both changed/);
	expect(tip).toMatch(/^[0-9a-f]{40}$/);
});

it("finds the remote and the repository a folder's GitHub remote names", async () => {
	const { cwd, env, git } = computer("");
	git("remote", "add", "origin", "git@github.com:Acme/Demo-App.git");
	git("remote", "add", "fork", "https://github.com/me/demo-app");
	expect(await folderRepository(cwd, env)).toBe("acme/demo-app");
	expect(await remoteForRepository(cwd, "me/demo-app", env)).toBe("fork");
	expect(await remoteForRepository(cwd, "x/y", env)).toBeNull();
});

it("a chat that came from the cloud gets its worktree from the cloud's branch on its first turn, then the edge is told", async () => {
	const { cwd, env, git } = computer("");
	fs.rmSync(path.join(cwd, "hello.txt"));
	const { commit } = cloudBranch(env, git);
	commit("cloud.txt", "from the cloud\n");
	const calls: string[] = [];
	const session = {
		port: async (op: string) => {
			calls.push(op);
			return op === "devicePlacement"
				? { folder: cwd, adoptBranch: "ytimesy/cloud-chat" }
				: {};
		},
	};
	const workspace = await deviceApiTurnWorkspace({
		session: session as never,
		allowed: () => true,
		env,
	})(
		{} as never,
		{ id: "abcdef12-0000-4000-8000-000000000000" } as never,
		new AbortController().signal,
	)();
	expect(fs.readFileSync(path.join(workspace.cwd, "cloud.txt"), "utf8")).toBe(
		"from the cloud\n",
	);
	expect(calls).toEqual(["devicePlacement", "deviceAdopted"]);
});

// The stand-in git is a shell script.
const posix = it.skipIf(process.platform === "win32");

/** A `git` that never answers, as one stuck behind the macOS Documents prompt. */
function stalledGit() {
	const bin = path.join(base, "stalled-bin");
	fs.mkdirSync(bin, { recursive: true });
	fs.writeFileSync(path.join(bin, "git"), "#!/bin/sh\nsleep 30\n", {
		mode: 0o755,
	});
	return {
		...process.env,
		PATH: `${bin}:${process.env.PATH}`,
		YTIMESY_GIT_TIMEOUT_MS: "300",
	};
}

posix("a git call that never answers ends within its bound", async () => {
	const { cwd } = computer("");
	const started = Date.now();
	await expect(git(cwd, ["status"], stalledGit())).rejects.toBeInstanceOf(
		GitTimedOut,
	);
	expect(Date.now() - started).toBeLessThan(5_000);
});

posix(
	"a folder whose git stalls says the folder needs access, and sets nothing up",
	async () => {
		const { cwd } = computer("");
		const env = stalledGit();
		const started = Date.now();
		const failure = await ensureChatWorktree(cwd, "abcd1234-0000", env, {
			allowed: () => true,
			confirmed: true,
		}).catch((error) => error);
		expect(failure).toBeInstanceOf(FolderAccessBlocked);
		expect(failure.message).toBe(FOLDER_ACCESS_MESSAGE);
		expect(Date.now() - started).toBeLessThan(5_000);
	},
);

it("a folder that opened a moment ago and whose git stalls is slow, not blocked", async () => {
	const { cwd } = computer("");
	await assertFolderAccess(cwd);
	const failure = await ensureChatWorktree(cwd, "abcd1234-0000", stalledGit(), {
		allowed: () => true,
		confirmed: true,
	}).catch((error) => error);
	expect(failure).toBeInstanceOf(FolderTooSlow);
	expect(failure.message).toBe(FOLDER_SLOW_MESSAGE);
	expect(failure.message).not.toMatch(/System Settings/);
});

it("a git that cannot start is never called a folder without git", async () => {
	const { cwd, env } = computer("");
	const failure = await ensureChatWorktree(
		cwd,
		"abcd1234-0000",
		// Too large an environment: the computer refuses to start the child (E2BIG).
		{ ...env, YTIMESY_FILLER: "x".repeat(4 * 1024 * 1024) },
		{ allowed: () => true, confirmed: true },
	).catch((error) => error);
	expect(failure.message).toBe(FOLDER_UNOPENED_MESSAGE);
});

it("a turn's workspace stops at a blocked folder before any git runs, and works again once it opens", async () => {
	const { cwd, env } = computer("");
	let open = false;
	const workspace = () =>
		deviceApiTurnWorkspace({
			session: { port: async () => ({ folder: cwd }) } as never,
			allowed: () => true,
			env: { ...env, PATH: "/nonexistent" },
			folderAccess: async () =>
				open ? { ok: true } : { ok: false, reason: "timeout" },
		})(
			{} as never,
			{ id: "eeeeee12-0000-4000-8000-0000000000ee" } as never,
			new AbortController().signal,
		)();
	await expect(workspace()).rejects.toBeInstanceOf(FolderAccessBlocked);
	// The retry path: the same send, once the person has allowed the folder.
	open = true;
	await expect(workspace()).rejects.not.toBeInstanceOf(FolderAccessBlocked);
});

it("the folder check before a turn refuses a blocked folder and passes an open one", async () => {
	await expect(
		assertFolderAccess("/x", async () => ({ ok: false, reason: "timeout" })),
	).rejects.toBeInstanceOf(FolderAccessBlocked);
	await expect(
		assertFolderAccess("/x", async () => ({ ok: false, reason: "denied" })),
	).rejects.toBeInstanceOf(FolderAccessBlocked);
	await expect(
		assertFolderAccess("/x", async () => ({ ok: true })),
	).resolves.toBeUndefined();
	// Refused after it opened before, and not openable for another reason: each its own line.
	await expect(
		assertFolderAccess("/x", async () => ({ ok: false, reason: "stopped" })),
	).rejects.toMatchObject({ message: FOLDER_STOPPED_MESSAGE });
	const unopened = await assertFolderAccess("/x", async () => ({
		ok: false,
		reason: "failed",
	})).catch((error) => error);
	expect(unopened.message).toBe(FOLDER_UNOPENED_MESSAGE);
	expect(unopened).not.toBeInstanceOf(FolderAccessBlocked);
	expect(unopened.message).not.toMatch(/access|permission|System Settings/i);
	// A folder that is simply gone keeps its own message from the workspace.
	await expect(
		assertFolderAccess("/x", async () => ({ ok: false, reason: "missing" })),
	).resolves.toBeUndefined();
});

it("never commits a secret file the agent or the person left in the worktree", async () => {
	const { cwd, env, git } = computer("");
	fs.writeFileSync(path.join(cwd, ".env"), "API_KEY=abc\n");
	fs.writeFileSync(path.join(cwd, ".env.local"), "API_KEY=abc\n");
	fs.writeFileSync(path.join(cwd, ".env.example"), "API_KEY=\n");
	fs.writeFileSync(path.join(cwd, "server.pem"), "-----BEGIN-----\n");
	await localTurnCommit(env)({ cwd } as never, "Add files");
	const committed = git("show", "--name-only", "--format=").split("\n").sort();
	expect(committed).toEqual([".env.example", "hello.txt"]);
});
