import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { localChatBranch } from "../../domain/local-route";
import { deviceMoveToCloud } from "./device-move-to-cloud";
import { ensureChatWorktree } from "./device-workspace";

let base: string;
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const SESSION = "abcdef12-0000-4000-8000-0000000000cc";
const BRANCH = localChatBranch(SESSION);
const SECRET_VALUE = "super-secret-value-123456";

/** A computer with a repository whose GitHub remote is really a bare folder. */
async function computer(options: { remote: boolean } = { remote: true }) {
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-move-")));
	fs.writeFileSync(path.join(base, "gitconfig"), "");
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
	const git = (cwd: string, ...args: string[]) =>
		execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
	const bare = path.join(base, "remote.git");
	fs.mkdirSync(bare);
	git(bare, "init", "--quiet", "--bare", "-b", "main");
	const folder = path.join(base, "app");
	fs.mkdirSync(folder);
	git(folder, "init", "--quiet", "-b", "main");
	fs.writeFileSync(path.join(folder, "README.md"), "# app\n");
	git(folder, "add", ".");
	git(folder, "commit", "--quiet", "-m", "first");
	if (options.remote) {
		git(folder, "remote", "add", "origin", "https://github.com/ada/app.git");
		git(
			folder,
			"config",
			`url.${bare}.insteadOf`,
			"https://github.com/ada/app.git",
		);
		git(folder, "push", "--quiet", "origin", "main");
	}
	const tree = await ensureChatWorktree(folder, SESSION, env, {
		allowed: () => true,
		confirmed: false,
	});
	// What the chat did in its worktree (not yet committed).
	fs.writeFileSync(path.join(tree.directory, "work.txt"), "the chat's work\n");
	// Files in the user's own folder that no commit holds.
	fs.writeFileSync(path.join(folder, "seed.csv"), "a,b\n1,2\n");
	fs.writeFileSync(
		path.join(folder, "key.txt"),
		"-----BEGIN PRIVATE KEY-----\nx\n",
	);
	fs.writeFileSync(
		path.join(folder, ".env"),
		`TOKEN=${SECRET_VALUE}\nlower=x\nAPI_URL=https://example.com\n`,
	);
	return { folder, bare, env, git, tree };
}

const item = (kind: string, id: string, text: string) => ({ kind, id, text });
const LOCAL_ITEMS = [
	item("userMessage", "u1", "hello"),
	item("agentMessage", "a1", "hi"),
	item("userMessage", "u2", "move this chat to the cloud"),
];

function fakeSession(input: {
	folder: string;
	serverIds: (string | null)[];
	commitFails?: boolean;
}) {
	const calls: { op: string; args: unknown }[] = [];
	return {
		calls,
		session: {
			turn: { session_id: SESSION },
			itemsFrom: "u2",
			port: vi.fn(async (op: string, args: unknown) => {
				calls.push({ op, args });
				if (op === "devicePlacement") return { folder: input.folder };
				if (op === "deviceMoveState") return { ids: input.serverIds };
				if (op === "deviceMoveHistory")
					return { written: (args as { items: unknown[] }).items.length };
				if (op === "deviceMoveCommit") {
					if (input.commitFails) throw new Error("not on this computer");
					return { placed: true };
				}
				if (op === "deviceSaveSecret") return true;
				throw new Error(`unexpected ${op}`);
			}),
		},
	};
}

const marked = vi.fn();
const history = {
	items: () =>
		LOCAL_ITEMS.map((value, position) => ({ position, item: value })),
	markMoved: marked,
};
beforeEach(() => marked.mockClear());

it("plans without sending anything: files with reasons, secret names only, history count", async () => {
	const { folder, bare, env } = await computer();
	const { session, calls } = fakeSession({ folder, serverIds: ["u1"] });
	const ports = deviceMoveToCloud({ session: session as never, history, env });
	const plan = await ports.plan("turn-1");
	expect(plan.branch).toBe(BRANCH);
	expect(plan.repository).toEqual({ kind: "project", name: "ada/app" });
	expect(plan.send).toEqual(["seed.csv"]);
	expect(plan.skipped.map((entry) => entry.path).sort()).toEqual([
		".env",
		"key.txt",
	]);
	expect(plan.secrets).toEqual(["API_URL", "TOKEN"]);
	expect(plan.secretsRefused).toEqual(["lower"]);
	// Items before the running turn's first item.
	expect(plan.historyItems).toBe(2);
	expect(JSON.stringify(plan)).not.toContain(SECRET_VALUE);
	// Nothing left the computer.
	expect(calls.map((call) => call.op)).toEqual(["devicePlacement"]);
	expect(
		execFileSync("git", ["branch", "--list"], {
			cwd: bare,
			env,
			encoding: "utf8",
		}),
	).not.toContain(BRANCH);
});

it("refuses to move in the turn of its plan and without a plan", async () => {
	const { folder, env } = await computer();
	const { session } = fakeSession({ folder, serverIds: [] });
	const ports = deviceMoveToCloud({ session: session as never, history, env });
	await expect(ports.move({ planId: "x", turnId: "turn-1" })).rejects.toThrow(
		/plan first/i,
	);
	const plan = await ports.plan("turn-1");
	await expect(
		ports.move({ planId: plan.planId, turnId: "turn-1" }),
	).rejects.toThrow(/not answered/i);
});

it("moves after the answer: history gap, approved file, work, push, then the flip, then the approved secret", async () => {
	const { folder, bare, env, git } = await computer();
	const { session, calls } = fakeSession({ folder, serverIds: ["u1"] });
	const ports = deviceMoveToCloud({ session: session as never, history, env });
	const plan = await ports.plan("turn-1");
	const moved = await ports.move({
		planId: plan.planId,
		turnId: "turn-2",
		includeFiles: ["seed.csv"],
		secrets: ["TOKEN"],
	});
	expect(moved).toMatchObject({
		moved: true,
		branch: BRANCH,
		historyItems: 1,
		files: 1,
		secrets: 1,
	});
	const ops = calls.map((call) => call.op);
	// History before the push, the flip after it, secrets after the flip.
	expect(ops).toEqual([
		"devicePlacement",
		"devicePlacement",
		"deviceMoveState",
		"deviceMoveHistory",
		"deviceMoveCommit",
		"deviceSaveSecret",
	]);
	expect(calls.find((call) => call.op === "deviceMoveHistory")?.args).toEqual({
		from: 1,
		items: [LOCAL_ITEMS[1]],
	});
	expect(calls.find((call) => call.op === "deviceMoveCommit")?.args).toEqual({
		branch: BRANCH,
	});
	expect(calls.find((call) => call.op === "deviceSaveSecret")?.args).toEqual({
		scope: "project",
		name: "TOKEN",
		kind: "runtime",
		value: SECRET_VALUE,
	});
	// The branch is on the remote with the chat's work and the approved file,
	// and not the refused ones.
	const files = git(bare, "ls-tree", "-r", "--name-only", BRANCH).split("\n");
	expect(files.sort()).toEqual(["README.md", "seed.csv", "work.txt"]);
	// This computer's copy of the chat became a snapshot.
	expect(marked).toHaveBeenCalledWith(SESSION);
	// The plan is gone: a second move needs a new plan.
	await expect(
		ports.move({ planId: plan.planId, turnId: "turn-3" }),
	).rejects.toThrow(/plan first/i);
});

it("refuses a file or a secret the plan did not list, before anything is sent", async () => {
	const { folder, bare, env } = await computer();
	const { session, calls } = fakeSession({ folder, serverIds: [] });
	const ports = deviceMoveToCloud({ session: session as never, history, env });
	const plan = await ports.plan("turn-1");
	await expect(
		ports.move({
			planId: plan.planId,
			turnId: "turn-2",
			includeFiles: ["key.txt"],
		}),
	).rejects.toThrow(/not in the plan/i);
	// Only the folder was read (once to plan, once to move).
	expect(calls.map((call) => call.op)).toEqual([
		"devicePlacement",
		"devicePlacement",
	]);
	expect(
		execFileSync("git", ["branch", "--list"], {
			cwd: bare,
			env,
			encoding: "utf8",
		}),
	).not.toContain(BRANCH);
});

it("leaves the chat on the computer when the push fails", async () => {
	const { folder, bare, env } = await computer();
	const { session, calls } = fakeSession({ folder, serverIds: [] });
	const ports = deviceMoveToCloud({ session: session as never, history, env });
	const plan = await ports.plan("turn-1");
	fs.rmSync(bare, { recursive: true, force: true });
	await expect(
		ports.move({ planId: plan.planId, turnId: "turn-2" }),
	).rejects.toThrow(/push/i);
	expect(calls.map((call) => call.op)).not.toContain("deviceMoveCommit");
	expect(marked).not.toHaveBeenCalled();
});

it("reports secrets that did not save after the flip, without failing the move", async () => {
	const { folder, env } = await computer();
	const { session } = fakeSession({ folder, serverIds: [] });
	session.port.mockImplementation(async (op: string, args: unknown) => {
		if (op === "devicePlacement") return { folder };
		if (op === "deviceMoveState") return { ids: [] };
		if (op === "deviceMoveHistory") return { written: 1 };
		if (op === "deviceMoveCommit") return { placed: true };
		if (op === "deviceSaveSecret")
			throw new Error(`refused ${JSON.stringify(args).length}`);
		throw new Error(`unexpected ${op}`);
	});
	const ports = deviceMoveToCloud({ session: session as never, history, env });
	const plan = await ports.plan("turn-1");
	const moved = await ports.move({
		planId: plan.planId,
		turnId: "turn-2",
		secrets: ["TOKEN"],
	});
	expect(moved.secrets).toBe(0);
	expect(moved.secretsFailed).toEqual(["TOKEN"]);
});

it("makes a private repository for a folder without one, pushes its main and the chat's branch, and links it", async () => {
	const { folder, bare, env, git } = await computer({ remote: false });
	const { session, calls } = fakeSession({ folder, serverIds: [] });
	const createRepository = vi.fn(async (name: string) => ({
		fullName: `ada/${name}`,
		defaultBranch: "main",
		cloneUrl: bare,
		sshUrl: bare,
	}));
	const ports = deviceMoveToCloud({
		session: session as never,
		history,
		env,
		createRepository,
	});
	const plan = await ports.plan("turn-1");
	expect(plan.repository).toEqual({ kind: "new", suggestedName: "app" });
	await ports.move({
		planId: plan.planId,
		turnId: "turn-2",
		repositoryName: "my-app",
	});
	expect(createRepository).toHaveBeenCalledWith("my-app", env);
	expect(git(bare, "rev-parse", "--verify", "main")).toMatch(/^[0-9a-f]{40}$/);
	expect(git(bare, "rev-parse", "--verify", BRANCH)).toMatch(/^[0-9a-f]{40}$/);
	expect(calls.find((call) => call.op === "deviceMoveCommit")?.args).toEqual({
		branch: BRANCH,
		repository: "ada/my-app",
	});
	// The folder now has the remote, for later fetches.
	expect(git(folder, "remote")).toBe("origin");
});

it("tells the agent when git or gh cannot do a step instead of throwing a stack", async () => {
	const { folder, env } = await computer({ remote: false });
	const { session } = fakeSession({ folder, serverIds: [] });
	const ports = deviceMoveToCloud({
		session: session as never,
		history,
		env,
		createRepository: async () => {
			throw new Error("gh is not signed in.");
		},
	});
	const plan = await ports.plan("turn-1");
	await expect(
		ports.move({ planId: plan.planId, turnId: "turn-2" }),
	).rejects.toThrow(/gh is not signed in/);
});
