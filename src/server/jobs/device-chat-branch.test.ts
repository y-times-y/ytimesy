import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	adoptCloudBranch,
	type ChatBranchRecord,
	deviceApiTurnWorkspace,
	ensureChatWorktree,
	LocalFolderRefused,
	localTurnCommit,
	pushChatBranch,
	settleChatBranch,
} from "./device-workspace";

/**
 * A chat's branch on a computer, with real git in a temporary repository:
 * decided before the first turn, recorded, and only ever followed, put back
 * or refused with a reason (src/domain/chat-branch.ts).
 */

const CHAT = "abcdef12-0000-4000-8000-000000000000";
const OTHER = "99999999-0000-4000-8000-000000000000";
const BRANCH = "ytimesy/local-abcdef12";

let base: string;
let repo: string;
let env: NodeJS.ProcessEnv;

function run(cwd: string, ...args: string[]) {
	return execFileSync("git", args, {
		cwd,
		env,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();
}

function init(initial = "main", commits = true) {
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-branch-")));
	fs.writeFileSync(
		path.join(base, "gitconfig"),
		`[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = ${initial}\n`,
	);
	env = {
		...process.env,
		HOME: base,
		GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
		GIT_CONFIG_NOSYSTEM: "1",
	};
	repo = path.join(base, "app");
	fs.mkdirSync(repo);
	run(repo, "init", "--quiet");
	if (!commits) return;
	fs.writeFileSync(path.join(repo, "README.md"), "# app\n");
	run(repo, "add", ".");
	run(repo, "commit", "--quiet", "-m", "first");
}

/** The record a computer keeps (the desktop's local store), in memory. */
function memoryRecord() {
	const branches = new Map<string, string>();
	const notes = new Map<string, string>();
	const calls: string[] = [];
	const record: ChatBranchRecord = {
		recorded: (id) => branches.get(id) ?? null,
		record: (id, branch, note) => {
			calls.push(`${id.slice(0, 2)}:${branch}`);
			branches.set(id, branch);
			if (note) notes.set(id, note);
		},
		takeNote: (id) => {
			const note = notes.get(id) ?? null;
			notes.delete(id);
			return note;
		},
	};
	return { record, branches, notes, calls };
}

beforeEach(() => init());
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

describe("deciding the branch before the first turn", () => {
	it("makes the name from the chat id, records it before the worktree exists, and keeps it", async () => {
		const memory = memoryRecord();
		const seen: boolean[] = [];
		const record: ChatBranchRecord = {
			...memory.record,
			record: (id, branch, note) => {
				// What exists when the name is written down: no worktree yet.
				seen.push(
					fs.existsSync(path.join(base, ".ytimesy-worktrees", "app-abcdef12")),
				);
				memory.record.record(id, branch, note);
			},
		};
		const first = await ensureChatWorktree(repo, CHAT, env, undefined, record);
		expect(first.branch).toBe(BRANCH);
		expect(first.branchNote).toBeUndefined();
		expect(seen[0]).toBe(false);
		expect(memory.branches.get(CHAT)).toBe(BRANCH);
		expect(run(first.directory, "branch", "--show-current")).toBe(BRANCH);
		// The next turn: the same name, no note.
		const again = await ensureChatWorktree(repo, CHAT, env, undefined, record);
		expect(again).toMatchObject({ branch: BRANCH, directory: first.directory });
		expect(again.branchNote).toBeUndefined();
	});

	it("names the worktree folder after the chat, so a branch change never moves it", async () => {
		const memory = memoryRecord();
		const tree = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		run(tree.directory, "branch", "-m", "feature/renamed");
		const after = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		expect(after.directory).toBe(tree.directory);
		expect(path.basename(after.directory)).toBe("app-abcdef12");
	});

	it("picks a free name BEFORE starting when a branch of that name is not the chat's, and says so", async () => {
		run(repo, "branch", BRANCH);
		const memory = memoryRecord();
		const tree = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		expect(tree.branch).toBe(`${BRANCH}-2`);
		expect(tree.branchNote).toContain(`${BRANCH}-2`);
		expect(memory.branches.get(CHAT)).toBe(`${BRANCH}-2`);
		// The stale branch is untouched, and the next turn keeps the recorded name.
		expect(run(repo, "rev-parse", "--verify", BRANCH)).toBeTruthy();
		const again = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		expect(again.branch).toBe(`${BRANCH}-2`);
		expect(again.branchNote).toBeUndefined();
	});

	it("treats a branch that differs only by case as taken (a case-insensitive disk holds one)", async () => {
		run(repo, "branch", "Ytimesy/Local-ABCDEF12");
		const memory = memoryRecord();
		const tree = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		expect(tree.branch).toBe(`${BRANCH}-2`);
	});

	it("refuses with a clear reason when a branch called ytimesy blocks every name", async () => {
		run(repo, "branch", "ytimesy");
		const memory = memoryRecord();
		await expect(
			ensureChatWorktree(repo, CHAT, env, undefined, memory.record),
		).rejects.toThrow(/Rename or delete the branch called ytimesy/);
	});

	it("gives two chats started at the same moment a branch and a folder each", async () => {
		const memory = memoryRecord();
		// A stale branch holds the second chat's usual name: its name is chosen
		// from a fresh listing, never the first chat's.
		run(repo, "branch", "ytimesy/local-99999999");
		const [a, b] = await Promise.all([
			ensureChatWorktree(repo, CHAT, env, undefined, memory.record),
			ensureChatWorktree(repo, OTHER, env, undefined, memory.record),
		]);
		expect(a.branch).toBe(BRANCH);
		expect(b.branch).toBe("ytimesy/local-99999999-2");
		expect(a.directory).not.toBe(b.directory);
		expect(new Set([a.branch, b.branch]).size).toBe(2);
	});

	it("gives a fork (a new chat id) its own branch and folder", async () => {
		const memory = memoryRecord();
		const first = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		const fork = await ensureChatWorktree(
			repo,
			OTHER,
			env,
			undefined,
			memory.record,
		);
		expect(fork.branch).toBe("ytimesy/local-99999999");
		expect(fork.branch).not.toBe(first.branch);
		expect(fork.directory).not.toBe(first.directory);
	});

	it("works in a repository whose default branch is not main, and in one set up by git init", async () => {
		fs.rmSync(base, { recursive: true, force: true });
		init("trunk");
		const memory = memoryRecord();
		const tree = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		expect(tree.branch).toBe(BRANCH);
		expect(run(repo, "branch", "--show-current")).toBe("trunk");
	});

	it("says a repository with no commit needs one, and records no half-made chat", async () => {
		fs.rmSync(base, { recursive: true, force: true });
		init("main", false);
		const memory = memoryRecord();
		await expect(
			ensureChatWorktree(repo, CHAT, env, undefined, memory.record),
		).rejects.toThrow(/Make one commit in app/);
		expect(
			fs.existsSync(path.join(base, ".ytimesy-worktrees", "app-abcdef12")),
		).toBe(false);
	});

	it("without a record keeps the name every existing chat has and reuses its branch", async () => {
		run(repo, "branch", BRANCH);
		const tree = await ensureChatWorktree(repo, CHAT, env);
		expect(tree.branch).toBe(BRANCH);
		expect(tree.branchNote).toBeUndefined();
	});

	it("starts the record from a worktree that existed before it (no migration, no note)", async () => {
		const legacy = await ensureChatWorktree(repo, CHAT, env);
		const memory = memoryRecord();
		const tree = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		expect(tree.directory).toBe(legacy.directory);
		expect(tree.branch).toBe(BRANCH);
		expect(tree.branchNote).toBeUndefined();
		expect(memory.branches.get(CHAT)).toBe(BRANCH);
	});
});

describe("a branch that changed under the chat", () => {
	async function started() {
		const memory = memoryRecord();
		const tree = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		return { memory, tree };
	}

	it("follows an agent that ran git branch -m, records the new name and says so once", async () => {
		const { memory, tree } = await started();
		run(tree.directory, "branch", "-m", "feature/renamed");
		const next = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		expect(next.branch).toBe("feature/renamed");
		expect(next.branchNote).toBe(
			`Git: this chat's branch changed from \`${BRANCH}\` to \`feature/renamed\`; \`feature/renamed\` is the chat's branch now. Commit on it.`,
		);
		expect(memory.branches.get(CHAT)).toBe("feature/renamed");
		// Said once: the next turn finds nothing to say.
		const after = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		expect(after.branchNote).toBeUndefined();
	});

	it("follows a git checkout -b or git switch to another ordinary branch", async () => {
		const { memory, tree } = await started();
		run(tree.directory, "switch", "-c", "wip/other");
		const next = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		expect(next).toMatchObject({ branch: "wip/other" });
		expect(next.branchNote).toContain("wip/other");
	});

	it("puts the worktree back when the user moved it onto the default branch", async () => {
		const { memory, tree } = await started();
		run(repo, "switch", "-c", "elsewhere");
		run(tree.directory, "switch", "main");
		const next = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		expect(next.branch).toBe(BRANCH);
		expect(next.branchNote).toContain("back on");
		expect(run(tree.directory, "branch", "--show-current")).toBe(BRANCH);
		expect(memory.branches.get(CHAT)).toBe(BRANCH);
	});

	it("puts the worktree back when the default branch is `master` and the remote's differs from the local one", async () => {
		const { memory, tree } = await started();
		run(repo, "branch", "master");
		run(tree.directory, "switch", "master");
		const next = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		expect(next.branch).toBe(BRANCH);
		expect(run(tree.directory, "branch", "--show-current")).toBe(BRANCH);
	});

	it("attaches a detached HEAD at the branch's tip again", async () => {
		const { memory, tree } = await started();
		run(tree.directory, "checkout", "--quiet", "--detach");
		const next = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		expect(next.branch).toBe(BRANCH);
		expect(next.branchNote).toContain("HEAD is detached");
		expect(run(tree.directory, "branch", "--show-current")).toBe(BRANCH);
	});

	it("moves the branch forward over commits made on a detached HEAD, losing none", async () => {
		const { memory, tree } = await started();
		run(tree.directory, "checkout", "--quiet", "--detach");
		fs.writeFileSync(path.join(tree.directory, "d.txt"), "d\n");
		run(tree.directory, "add", ".");
		run(tree.directory, "commit", "--quiet", "-m", "on detached head");
		const head = run(tree.directory, "rev-parse", "HEAD");
		await ensureChatWorktree(repo, CHAT, env, undefined, memory.record);
		expect(run(tree.directory, "rev-parse", BRANCH)).toBe(head);
		expect(run(tree.directory, "branch", "--show-current")).toBe(BRANCH);
	});

	it("refuses, with the way out, a detached HEAD whose commits the branch lacks while the branch moved on", async () => {
		const { memory, tree } = await started();
		const start = run(tree.directory, "rev-parse", "HEAD");
		fs.writeFileSync(path.join(tree.directory, "a.txt"), "a\n");
		run(tree.directory, "add", ".");
		run(tree.directory, "commit", "--quiet", "-m", "on the branch");
		run(tree.directory, "checkout", "--quiet", start);
		fs.writeFileSync(path.join(tree.directory, "b.txt"), "b\n");
		run(tree.directory, "add", ".");
		run(tree.directory, "commit", "--quiet", "-m", "elsewhere");
		const detached = run(tree.directory, "rev-parse", "HEAD");
		const error = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		).catch((e: Error) => e);
		expect(error).toBeInstanceOf(LocalFolderRefused);
		expect((error as Error).message).toContain("git branch rescue");
		expect((error as Error).message).toContain(`git switch ${BRANCH}`);
		// Nothing moved.
		expect(run(tree.directory, "rev-parse", "HEAD")).toBe(detached);
	});

	it("leaves a worktree in the middle of a rebase alone and says why", async () => {
		const { memory, tree } = await started();
		fs.writeFileSync(path.join(tree.directory, "README.md"), "mine\n");
		run(tree.directory, "commit", "--quiet", "-am", "mine");
		run(repo, "switch", "--quiet", "-c", "topic", "main");
		fs.writeFileSync(path.join(repo, "README.md"), "theirs\n");
		run(repo, "commit", "--quiet", "-am", "theirs");
		run(repo, "switch", "--quiet", "main");
		try {
			run(tree.directory, "rebase", "topic");
		} catch {
			// The conflict is the point.
		}
		expect(run(tree.directory, "branch", "--show-current")).toBe("");
		const error = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		).catch((e: Error) => e);
		expect((error as Error).message).toMatch(/rebase.*in progress/);
		expect(run(tree.directory, "branch", "--show-current")).toBe("");
	});

	it("keeps the recorded name when the worktree folder was removed and the branch stayed", async () => {
		const { memory, tree } = await started();
		fs.writeFileSync(path.join(tree.directory, "kept.txt"), "k\n");
		run(tree.directory, "add", ".");
		run(tree.directory, "commit", "--quiet", "-m", "kept");
		run(repo, "worktree", "remove", "--force", tree.directory);
		const next = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		expect(next.branch).toBe(BRANCH);
		expect(next.branchNote).toBeUndefined();
		expect(fs.existsSync(path.join(next.directory, "kept.txt"))).toBe(true);
	});

	it("makes the same name again, and says so, when both the worktree and the branch were deleted", async () => {
		const { memory, tree } = await started();
		run(repo, "worktree", "remove", "--force", tree.directory);
		run(repo, "branch", "-D", BRANCH);
		const next = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		expect(next.branch).toBe(BRANCH);
		expect(next.branchNote).toContain("was missing");
		expect(run(next.directory, "branch", "--show-current")).toBe(BRANCH);
	});

	it("keeps the chat's name through a user's own branch of the same name made later", async () => {
		const { memory } = await started();
		// The record, not the name, says whose it is.
		const next = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		expect(next.branch).toBe(BRANCH);
	});
});

describe("committing and pushing land on the recorded branch", () => {
	it("commits on the branch the agent renamed to, and records it for the agent's next turn", async () => {
		const memory = memoryRecord();
		const tree = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		run(tree.directory, "branch", "-m", "feature/renamed");
		fs.writeFileSync(path.join(tree.directory, "x.txt"), "x\n");
		const result = await localTurnCommit(
			env,
			undefined,
			memory.record,
		)({ cwd: tree.directory, chatId: CHAT, branch: BRANCH } as never, "Add x");
		expect(result?.notice).toContain("Committed on feature/renamed");
		expect(run(repo, "log", "-1", "--format=%s", "feature/renamed")).toBe(
			"Add x",
		);
		expect(memory.branches.get(CHAT)).toBe("feature/renamed");
		// The agent hears of it at its next turn start, once.
		expect(memory.record.takeNote?.(CHAT)).toContain("feature/renamed");
		expect(memory.record.takeNote?.(CHAT)).toBeNull();
	});

	it("does not commit on a default branch the worktree was moved to: it goes back and commits on the chat's branch", async () => {
		const memory = memoryRecord();
		const tree = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		run(repo, "switch", "--quiet", "-c", "elsewhere");
		run(tree.directory, "switch", "--quiet", "main");
		fs.writeFileSync(path.join(tree.directory, "x.txt"), "x\n");
		const result = await localTurnCommit(
			env,
			undefined,
			memory.record,
		)({ cwd: tree.directory, chatId: CHAT, branch: BRANCH } as never, "Add x");
		expect(result?.notice).toContain(`Committed on ${BRANCH}`);
		expect(run(repo, "log", "-1", "--format=%s", BRANCH)).toBe("Add x");
		expect(run(repo, "log", "-1", "--format=%s", "main")).toBe("first");
	});

	it("does not commit onto a detached HEAD whose commits would be hidden, and says where the changes are", async () => {
		const memory = memoryRecord();
		const tree = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		const start = run(tree.directory, "rev-parse", "HEAD");
		fs.writeFileSync(path.join(tree.directory, "a.txt"), "a\n");
		run(tree.directory, "add", ".");
		run(tree.directory, "commit", "--quiet", "-m", "on the branch");
		run(tree.directory, "checkout", "--quiet", start);
		fs.writeFileSync(path.join(tree.directory, "b.txt"), "b\n");
		run(tree.directory, "add", ".");
		run(tree.directory, "commit", "--quiet", "-m", "elsewhere");
		fs.writeFileSync(path.join(tree.directory, "c.txt"), "c\n");
		const result = await localTurnCommit(
			env,
			undefined,
			memory.record,
		)({ cwd: tree.directory, chatId: CHAT, branch: BRANCH } as never, "Add c");
		expect(result?.notice).toContain("were not committed");
		expect(result?.notice).toContain(tree.directory);
		expect(run(tree.directory, "status", "--porcelain")).toContain("c.txt");
	});

	it("pushes the recorded branch for Move to cloud, under its own name, and tells a refused push", async () => {
		const remote = path.join(base, "remote.git");
		run(base, "init", "--quiet", "--bare", remote);
		run(repo, "remote", "add", "origin", remote);
		const memory = memoryRecord();
		const tree = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		run(tree.directory, "branch", "-m", "feature/renamed");
		fs.writeFileSync(path.join(tree.directory, "x.txt"), "x\n");
		const pushed = await pushChatBranch(repo, CHAT, env, memory.record);
		expect(pushed).toBe("feature/renamed");
		expect(
			run(remote, "log", "-1", "--format=%s", "feature/renamed"),
		).toContain("Work from this computer");
	});

	it("refuses a push whose name the remote holds with different history, without force or rename", async () => {
		const remote = path.join(base, "remote.git");
		run(base, "init", "--quiet", "--bare", remote);
		run(repo, "remote", "add", "origin", remote);
		const memory = memoryRecord();
		const tree = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		fs.writeFileSync(path.join(tree.directory, "x.txt"), "x\n");
		run(tree.directory, "add", ".");
		run(tree.directory, "commit", "--quiet", "-m", "mine");
		// Someone else's history under the chat's name: it moved on from main.
		fs.writeFileSync(path.join(repo, "y.txt"), "y\n");
		run(repo, "add", ".");
		run(repo, "commit", "--quiet", "-m", "main moves");
		run(
			repo,
			"push",
			"--quiet",
			"origin",
			"main:refs/heads/ytimesy/local-abcdef12",
		);
		await expect(
			pushChatBranch(repo, CHAT, env, memory.record),
		).rejects.toThrow(
			/already has ytimesy\/local-abcdef12 with different history/,
		);
		expect(memory.branches.get(CHAT)).toBe(BRANCH);
	});
});

describe("a cloud chat adopted on a computer", () => {
	function cloud(branch: string) {
		const remote = path.join(base, "remote.git");
		run(base, "init", "--quiet", "--bare", remote);
		run(repo, "remote", "add", "origin", remote);
		run(repo, "push", "--quiet", "origin", "main");
		run(repo, "switch", "--quiet", "-c", branch);
		fs.writeFileSync(path.join(repo, "cloud.txt"), "c\n");
		run(repo, "add", ".");
		run(repo, "commit", "--quiet", "-m", "cloud work");
		run(repo, "push", "--quiet", "origin", branch);
		run(repo, "switch", "--quiet", "main");
		run(repo, "branch", "-D", branch);
	}

	it("keeps the cloud's branch name: one name on both sides", async () => {
		cloud("ytimesy/fix-parser-0c4a1e");
		const memory = memoryRecord();
		const tree = await adoptCloudBranch(
			repo,
			CHAT,
			"ytimesy/fix-parser-0c4a1e",
			{ chatBranch: memory.record },
			env,
		);
		expect(tree.branch).toBe("ytimesy/fix-parser-0c4a1e");
		expect(memory.branches.get(CHAT)).toBe("ytimesy/fix-parser-0c4a1e");
		expect(run(tree.directory, "branch", "--show-current")).toBe(
			"ytimesy/fix-parser-0c4a1e",
		);
		// The next turn's worktree check agrees: nothing to say.
		const next = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		expect(next.branch).toBe("ytimesy/fix-parser-0c4a1e");
		expect(next.branchNote).toBeUndefined();
	});

	it("gives a cloud chat that worked on the default branch its own local name, and says so", async () => {
		const remote = path.join(base, "remote.git");
		run(base, "init", "--quiet", "--bare", remote);
		run(repo, "remote", "add", "origin", remote);
		run(repo, "push", "--quiet", "origin", "main");
		run(repo, "switch", "--quiet", "-c", "elsewhere");
		const memory = memoryRecord();
		const tree = await adoptCloudBranch(
			repo,
			CHAT,
			"main",
			{ chatBranch: memory.record },
			env,
		);
		expect(tree.branch).toBe(BRANCH);
		expect(tree.branchNote).toContain(BRANCH);
	});

	it("falls back to its own name when the cloud's branch is checked out in the user's folder", async () => {
		cloud("ytimesy/fix-parser-0c4a1e");
		run(repo, "fetch", "--quiet", "origin", "ytimesy/fix-parser-0c4a1e");
		run(
			repo,
			"switch",
			"--quiet",
			"-c",
			"ytimesy/fix-parser-0c4a1e",
			"FETCH_HEAD",
		);
		const memory = memoryRecord();
		const tree = await adoptCloudBranch(
			repo,
			CHAT,
			"ytimesy/fix-parser-0c4a1e",
			{ chatBranch: memory.record },
			env,
		);
		expect(tree.branch).toBe(BRANCH);
	});
});

describe("the turn's workspace tells the agent", () => {
	it("hands the recorded branch and one note (what a commit found, then what the start found) to the turn", async () => {
		const memory = memoryRecord();
		const tree = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		// A commit at the end of the last turn found the agent had renamed it.
		run(tree.directory, "branch", "-m", "feature/renamed");
		fs.writeFileSync(path.join(tree.directory, "x.txt"), "x\n");
		await localTurnCommit(
			env,
			undefined,
			memory.record,
		)({ cwd: tree.directory, chatId: CHAT, branch: BRANCH } as never, "Add x");
		const prepare = deviceApiTurnWorkspace({
			session: {
				port: async (op: string) =>
					op === "devicePlacement"
						? { folder: repo, adoptBranch: null }
						: op === "deviceCommitAuthor"
							? { author: null }
							: {},
				history: async () => ({ messages: [] }),
			} as never,
			allowed: (folder) => folder === repo,
			env,
			folderAccess: async () => ({ ok: true }) as never,
			chatBranch: memory.record,
		});
		const workspace = (await prepare(
			{} as never,
			{ id: CHAT } as never,
			new AbortController().signal,
		)()) as { branch?: string; branchNote?: string; chatId?: string };
		expect(workspace.branch).toBe("feature/renamed");
		expect(workspace.chatId).toBe(CHAT);
		// One note, once.
		expect(workspace.branchNote?.match(/Git:/g)).toHaveLength(1);
		const again = (await prepare(
			{} as never,
			{ id: CHAT } as never,
			new AbortController().signal,
		)()) as { branchNote?: string };
		expect(again.branchNote).toBeUndefined();
	});
});

describe("settling the branch directly", () => {
	it("says nothing when the worktree is on the branch it is recorded on", async () => {
		const memory = memoryRecord();
		const tree = await ensureChatWorktree(
			repo,
			CHAT,
			env,
			undefined,
			memory.record,
		);
		expect(
			await settleChatBranch(
				tree.directory,
				repo,
				CHAT,
				BRANCH,
				memory.record,
				env,
			),
		).toEqual({ branch: BRANCH });
	});
});
