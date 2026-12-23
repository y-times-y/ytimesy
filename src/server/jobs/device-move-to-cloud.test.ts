import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { localChatBranch } from "../../domain/local-route";
import { clearMovePlans, deviceMoveToCloud } from "./device-move-to-cloud";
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
/** A message the person sent from the composer: only such a one approves. */
const said = (id: string, text: string) => ({
	...item("userMessage", id, text),
	sentBy: "person" as const,
});
/** u1 is the turn that plans; u2 is the user's answer, the turn that moves. */
const LOCAL_ITEMS = [
	said("u0", "hello"),
	item("agentMessage", "a0", "hi"),
	said("u1", "move this chat to the cloud"),
	item("agentMessage", "a1", "Here is the plan. Go ahead?"),
	said("u2", "yes, go ahead"),
	item(
		"userMessage",
		"w1",
		"Something changed in this project's threads.\n\ndone",
	),
	item("notice", "n1", ""),
];

function fakeSession(input: {
	folder: string;
	serverIds: (string | null)[];
	commitFails?: boolean;
	historyFails?: boolean;
	/** 'device': the server holds none of the chat's content (local-first on). */
	contentHome?: "device" | "account";
	itemsFrom?: string;
}) {
	const calls: { op: string; args: unknown }[] = [];
	const session = {
		turn: { session_id: SESSION },
		itemsFrom: input.itemsFrom ?? "u1",
		port: vi.fn(async (op: string, args: unknown) => {
			calls.push({ op, args });
			if (op === "devicePlacement") return { folder: input.folder };
			if (op === "deviceMoveState")
				return {
					ids: input.serverIds,
					contentHome: input.contentHome ?? "account",
				};
			if (op === "deviceMoveAbort") return { restored: true };
			if (op === "deviceMoveHistory" && input.historyFails)
				throw new Error("device chat content is not stored here");
			if (op === "deviceMoveHistory")
				return { written: (args as { items: unknown[] }).items.length };
			if (op === "deviceMoveCommit") {
				if (input.commitFails) throw new Error("not on this computer");
				return { placed: true };
			}
			if (op === "deviceSaveSecret") return true;
			throw new Error(`unexpected ${op}`);
		}),
	};
	return { calls, session };
}

/** The item that started the running turn. */
let running = "u1";
/** The chat's record while that turn runs: nothing of a later turn is in it yet. */
const recorded = (items: readonly { id: string; kind: string }[]) => {
	const start = items.findIndex(({ id }) => id === running);
	const next = items.findIndex(
		({ kind }, index) => index > start && kind === "userMessage",
	);
	return items
		.slice(0, next === -1 ? undefined : next)
		.map((value, position) => ({ position, item: value }));
};
const marked = vi.fn();
const history = {
	items: () => recorded(LOCAL_ITEMS),
	markMoved: marked,
};
const yes = vi.fn(async (_summary: unknown) => true);
beforeEach(() => {
	clearMovePlans();
	marked.mockClear();
	yes.mockClear();
});

/** The ports for one turn of the chat; `itemsFrom` is the item that started that turn. */
function turn(
	session: ReturnType<typeof fakeSession>["session"],
	itemsFrom: string,
	env: NodeJS.ProcessEnv,
	extra: Partial<Parameters<typeof deviceMoveToCloud>[0]> = {},
) {
	session.itemsFrom = itemsFrom;
	running = itemsFrom;
	return deviceMoveToCloud({
		session: session as never,
		history,
		env,
		confirm: yes,
		...extra,
	});
}

const refusedOps = ["devicePlacement", "devicePlacement"];
// The chat's work is committed (asking for the user's identity) before the push.
const committedOps = [...refusedOps, "deviceCommitAuthor"];
const branches = (bare: string, env: NodeJS.ProcessEnv) =>
	execFileSync("git", ["branch", "--list"], {
		cwd: bare,
		env,
		encoding: "utf8",
	});

it("plans without sending anything: files with reasons, secret names only, history count, and no plan file", async () => {
	const { folder, bare, env } = await computer();
	const { session, calls } = fakeSession({ folder, serverIds: ["u0"] });
	const plan = await turn(session, "u1", env).plan("turn-1");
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
	// The turn that plans is part of the chat too.
	expect(plan.historyItems).toBe(4);
	expect(JSON.stringify(plan)).not.toContain(SECRET_VALUE);
	// Nothing left the computer, and nothing the agent's shell could rewrite was written.
	expect(calls.map((call) => call.op)).toEqual(["devicePlacement"]);
	expect(yes).not.toHaveBeenCalled();
	expect(
		fs
			.readdirSync(path.join(folder, ".git"))
			.filter((name) => name.includes("move-plan")),
	).toEqual([]);
	expect(branches(bare, env)).not.toContain(BRANCH);
});

it("says in the plan and in the dialog when the chat's messages contain what look like keys", async () => {
	const { folder, env } = await computer();
	const { session } = fakeSession({ folder, serverIds: [] });
	const withKey = {
		items: () =>
			recorded([
				...LOCAL_ITEMS.slice(0, 1),
				said("k0", "use OPENAI_API_KEY=abcdefgh12345678"),
				...LOCAL_ITEMS.slice(1),
			]),
		markMoved: marked,
	};
	const plain = await turn(session, "u1", env).plan("turn-1");
	expect(plain.messagesHaveKeys).toBe(false);
	clearMovePlans();
	const plan = await turn(session, "u1", env, { history: withKey }).plan(
		"turn-1",
	);
	expect(plan.messagesHaveKeys).toBe(true);
	expect(JSON.stringify(plan)).not.toContain("abcdefgh12345678");
	await turn(session, "u2", env, { history: withKey }).move({
		planId: plan.planId,
		turnId: "turn-2",
	});
	expect(yes).toHaveBeenCalledWith(
		expect.objectContaining({ messagesHaveKeys: true }),
	);
});

it("refuses to move in the turn of its plan and without a plan", async () => {
	const { folder, env } = await computer();
	const { session } = fakeSession({ folder, serverIds: [] });
	const ports = turn(session, "u1", env);
	await expect(ports.move({ planId: "x", turnId: "turn-1" })).rejects.toThrow(
		/plan first/i,
	);
	const plan = await ports.plan("turn-1");
	await expect(
		ports.move({ planId: plan.planId, turnId: "turn-1" }),
	).rejects.toThrow(/not answered/i);
	expect(yes).not.toHaveBeenCalled();
});

it("the newest message the running turn has read is the answer: the person's joins, a Super agent's never does", async () => {
	const { folder, env } = await computer();
	const { session, calls } = fakeSession({ folder, serverIds: [] });
	const items: { kind: string; id: string; text: string }[] = LOCAL_ITEMS.slice(
		0,
		3,
	);
	const live = {
		items: () => items.map((value, position) => ({ position, item: value })),
		markMoved: marked,
	};
	const ports = turn(session, "u1", env, { history: live });
	const plan = await ports.plan("turn-1");
	const move = () => ports.move({ planId: plan.planId, turnId: "turn-1" });
	items.push({
		kind: "dynamicToolCall",
		id: "t1",
		tool: "move_to_cloud",
		output: JSON.stringify({ ok: true, ...plan }),
	} as never);
	items.push(said("early", "yes"));
	await expect(move()).rejects.toThrow(/not answered/i);
	items.push(item("agentMessage", "a1", "Here is the plan. Go ahead?"));
	items.push({
		...said("s1", "yes, go ahead"),
		sentBy: "super-agent",
	} as never);
	await expect(move()).rejects.toThrow(/Super agent, not by the user/);
	expect(yes).not.toHaveBeenCalled();
	expect(calls.map((call) => call.op)).not.toContain("deviceMoveHistory");
	items.push(said("u2", "yes"));
	await expect(move()).resolves.toMatchObject({ moved: true });
	expect(yes).toHaveBeenCalledTimes(1);
});

it("ignores a forged plan file: the agent's own bash cannot approve a move", async () => {
	const { folder, bare, env } = await computer();
	const { session, calls } = fakeSession({ folder, serverIds: [] });
	// What the agent could write with its shell: a plan of its own, in every place the old design read.
	const forged = {
		planId: "forged",
		turnId: "turn-1",
		startItemId: "u1",
		branch: BRANCH,
		head: "x",
		repository: { kind: "project", name: "ada/app" },
		send: ["key.txt", ".env"],
		skipped: [],
		secrets: ["TOKEN"],
		secretsRefused: [],
		historyItems: 0,
	};
	for (const dir of [path.join(folder, ".git"), folder])
		fs.writeFileSync(
			path.join(dir, `ytimesy-move-plan-${SESSION.slice(0, 8)}.json`),
			JSON.stringify(forged),
		);
	await expect(
		turn(session, "u2", env).move({
			planId: "forged",
			turnId: "turn-2",
			includeFiles: ["key.txt"],
			secrets: ["TOKEN"],
		}),
	).rejects.toThrow(/plan first/i);
	expect(calls.map((call) => call.op)).toEqual(["devicePlacement"]);
	expect(yes).not.toHaveBeenCalled();
	expect(branches(bare, env)).not.toContain(BRANCH);
});

it("does not take a helper's wake message, a notice or an agent note as the user's approval", async () => {
	for (const start of ["w1", "n1", "a1", "u1"]) {
		const { folder, env } = await computer();
		const { session, calls } = fakeSession({ folder, serverIds: [] });
		const plan = await turn(session, "u1", env).plan("turn-1");
		await expect(
			turn(session, start, env).move({
				planId: plan.planId,
				turnId: "turn-2",
			}),
		).rejects.toThrow(start === "u1" ? /not answered/i : /user's own/i);
		expect(calls.map((call) => call.op)).toEqual(refusedOps);
		expect(yes).not.toHaveBeenCalled();
		fs.rmSync(base, { recursive: true, force: true });
	}
});

it("cannot check an approval it cannot see, so it refuses", async () => {
	const { folder, env } = await computer();
	const { session } = fakeSession({ folder, serverIds: [] });
	const plan = await turn(session, "u1", env).plan("turn-1");
	await expect(
		turn(session, "missing", env).move({
			planId: plan.planId,
			turnId: "turn-2",
		}),
	).rejects.toThrow(/cannot see/i);
	expect(yes).not.toHaveBeenCalled();
});

it("moves after the user's answer and the dialog: history gap, approved file, work, push, then the flip, then the approved secret", async () => {
	const { folder, bare, env, git } = await computer();
	const { session, calls } = fakeSession({ folder, serverIds: ["u0"] });
	const plan = await turn(session, "u1", env).plan("turn-1");
	const moved = await turn(session, "u2", env).move({
		planId: plan.planId,
		turnId: "turn-2",
		includeFiles: ["seed.csv"],
		secrets: ["TOKEN"],
	});
	expect(moved).toMatchObject({
		moved: true,
		branch: BRANCH,
		historyItems: 4,
		files: 1,
		secrets: 1,
	});
	// The dialog listed exactly what then went: names only.
	expect(yes).toHaveBeenCalledTimes(1);
	expect(yes.mock.calls[0]?.[0]).toEqual({
		branch: BRANCH,
		repository: "ada/app",
		newRepository: false,
		files: ["seed.csv"],
		secrets: ["TOKEN"],
		historyItems: 4,
	});
	expect(JSON.stringify(yes.mock.calls)).not.toContain(SECRET_VALUE);
	const ops = calls.map((call) => call.op);
	// History before the push, the flip after it, secrets after the flip.
	expect(ops).toEqual([
		"devicePlacement",
		"devicePlacement",
		"deviceCommitAuthor",
		"deviceMoveState",
		"deviceMoveHistory",
		"deviceMoveCommit",
		"deviceSaveSecret",
	]);
	expect(calls.find((call) => call.op === "deviceMoveHistory")?.args).toEqual({
		from: 1,
		items: LOCAL_ITEMS.slice(1, 4),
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
	// The server already holds this chat's running turn: nothing of it is left to send.
	expect(marked).toHaveBeenCalledWith(SESSION, undefined);
	// The plan is gone: a second move needs a new plan.
	await expect(
		turn(session, "u2", env).move({ planId: plan.planId, turnId: "turn-3" }),
	).rejects.toThrow(/plan first/i);
});

it("sends nothing and drops the plan when the person declines the dialog, or when no dialog can be shown", async () => {
	const { folder, bare, env } = await computer();
	const { session, calls } = fakeSession({ folder, serverIds: [] });
	const plan = await turn(session, "u1", env).plan("turn-1");
	const no = vi.fn(async () => false);
	await expect(
		turn(session, "u2", env, { confirm: no }).move({
			planId: plan.planId,
			turnId: "turn-2",
			includeFiles: ["seed.csv"],
			secrets: ["TOKEN"],
		}),
	).rejects.toThrow(/declined/i);
	expect(no).toHaveBeenCalledTimes(1);
	expect(calls.map((call) => call.op)).toEqual(refusedOps);
	expect(marked).not.toHaveBeenCalled();
	// Declined plans are gone: the agent cannot just ask again.
	await expect(
		turn(session, "u2", env).move({ planId: plan.planId, turnId: "turn-3" }),
	).rejects.toThrow(/plan first/i);
	// No dialog on this computer (not the desktop app): refused, nothing sent.
	const again = await turn(session, "u1", env).plan("turn-1");
	session.itemsFrom = running = "u2";
	await expect(
		deviceMoveToCloud({ session: session as never, history, env }).move({
			planId: again.planId,
			turnId: "turn-2",
		}),
	).rejects.toThrow(/desktop app/i);
	expect(calls.map((call) => call.op)).not.toContain("deviceMoveHistory");
	expect(branches(bare, env)).not.toContain(BRANCH);
});

it("never sends a symlink: one to a file outside the folder is skipped with a reason and refused if named", async () => {
	const { folder, bare, env } = await computer();
	const outside = path.join(base, "home-secret");
	fs.writeFileSync(outside, "private bytes with no pattern in them\n");
	fs.symlinkSync(outside, path.join(folder, "notes"));
	const { session } = fakeSession({ folder, serverIds: [] });
	const plan = await turn(session, "u1", env).plan("turn-1");
	expect(plan.send).toEqual(["seed.csv"]);
	expect(plan.skipped).toContainEqual({
		path: "notes",
		reason: "symbolic link",
	});
	await expect(
		turn(session, "u2", env).move({
			planId: plan.planId,
			turnId: "turn-2",
			includeFiles: ["notes"],
		}),
	).rejects.toThrow(/not in the plan/i);
	// A regular file that becomes a link between the plan and the move is not copied either.
	const seed = path.join(folder, "seed.csv");
	fs.rmSync(seed);
	fs.symlinkSync(outside, seed);
	await expect(
		turn(session, "u2", env).move({
			planId: plan.planId,
			turnId: "turn-2",
			includeFiles: ["seed.csv"],
		}),
	).rejects.toThrow(/symbolic link|outside/i);
	expect(yes).not.toHaveBeenCalled();
	expect(branches(bare, env)).not.toContain(BRANCH);
});

it("refuses a file or a secret the plan did not list, before anything is sent", async () => {
	const { folder, bare, env } = await computer();
	const { session, calls } = fakeSession({ folder, serverIds: [] });
	const plan = await turn(session, "u1", env).plan("turn-1");
	await expect(
		turn(session, "u2", env).move({
			planId: plan.planId,
			turnId: "turn-2",
			includeFiles: ["key.txt"],
		}),
	).rejects.toThrow(/not in the plan/i);
	// Only the folder was read (once to plan, once to move).
	expect(calls.map((call) => call.op)).toEqual(refusedOps);
	expect(yes).not.toHaveBeenCalled();
	expect(branches(bare, env)).not.toContain(BRANCH);
});

it("leaves the chat on the computer when the push fails", async () => {
	const { folder, bare, env } = await computer();
	const { session, calls } = fakeSession({ folder, serverIds: [] });
	const plan = await turn(session, "u1", env).plan("turn-1");
	fs.rmSync(bare, { recursive: true, force: true });
	await expect(
		turn(session, "u2", env).move({ planId: plan.planId, turnId: "turn-2" }),
	).rejects.toThrow(/push/i);
	// The server is never touched: no state read, no history, no commit, no abort.
	expect(calls.map((call) => call.op)).toEqual(committedOps);
	expect(marked).not.toHaveBeenCalled();
});

async function approvedMove(input: {
	commitFails?: boolean;
	historyFails?: boolean;
	contentHome?: "device" | "account";
}) {
	const { folder, env } = await computer();
	const fake = fakeSession({ folder, serverIds: [], ...input });
	const plan = await turn(fake.session, "u1", env).plan("turn-1");
	const result = turn(fake.session, "u2", env).move({
		planId: plan.planId,
		turnId: "turn-2",
		secrets: ["TOKEN"],
	});
	return { ...fake, result };
}

it("a content-free chat (local-first on) moves: history writes first, then the commit, no abort", async () => {
	const { calls, result } = await approvedMove({ contentHome: "device" });
	await expect(result).resolves.toMatchObject({ moved: true, secrets: 1 });
	expect(calls.map((call) => call.op)).toEqual([
		"devicePlacement",
		"devicePlacement",
		"deviceCommitAuthor",
		"deviceMoveState",
		"deviceMoveHistory",
		"deviceMoveCommit",
		"deviceSaveSecret",
	]);
});

it("a failed history write puts a content-free chat back: abort, no commit, no secrets, local copy untouched", async () => {
	const { calls, result } = await approvedMove({
		contentHome: "device",
		historyFails: true,
	});
	await expect(result).rejects.toThrow(/stays on this computer/i);
	const ops = calls.map((call) => call.op);
	expect(ops).toContain("deviceMoveAbort");
	expect(ops).not.toContain("deviceMoveCommit");
	expect(ops).not.toContain("deviceSaveSecret");
	expect(marked).not.toHaveBeenCalled();
});

it("a failed commit after the history put a content-free chat back, secrets unsent", async () => {
	const { calls, result } = await approvedMove({
		contentHome: "device",
		commitFails: true,
	});
	await expect(result).rejects.toThrow(/stays on this computer/i);
	const ops = calls.map((call) => call.op);
	expect(ops.indexOf("deviceMoveAbort")).toBeGreaterThan(
		ops.indexOf("deviceMoveCommit"),
	);
	expect(ops).not.toContain("deviceSaveSecret");
	expect(marked).not.toHaveBeenCalled();
});

it("a chat whose content was already the account's is never aborted (its items were there before the move)", async () => {
	const { calls, result } = await approvedMove({
		contentHome: "account",
		commitFails: true,
	});
	await expect(result).rejects.toThrow(/stays on this computer/i);
	expect(calls.map((call) => call.op)).not.toContain("deviceMoveAbort");
});

it("reports secrets that did not save after the flip, without failing the move", async () => {
	const { folder, env } = await computer();
	const { session } = fakeSession({ folder, serverIds: [] });
	session.port.mockImplementation(async (op: string, args: unknown) => {
		if (op === "devicePlacement") return { folder };
		if (op === "deviceMoveState")
			return { ids: [], contentHome: "account" as const };
		if (op === "deviceMoveHistory") return { written: 1 };
		if (op === "deviceMoveCommit") return { placed: true };
		if (op === "deviceSaveSecret")
			throw new Error(`refused ${JSON.stringify(args).length}`);
		throw new Error(`unexpected ${op}`);
	});
	const plan = await turn(session, "u1", env).plan("turn-1");
	const moved = await turn(session, "u2", env).move({
		planId: plan.planId,
		turnId: "turn-2",
		secrets: ["TOKEN"],
	});
	expect(moved.secrets).toBe(0);
	expect(moved.secretsFailed).toEqual(["TOKEN"]);
});

it("makes a private repository for a folder without one, shows it as new in the dialog, pushes its main and the chat's branch, and links it", async () => {
	const { folder, bare, env, git } = await computer({ remote: false });
	const { session, calls } = fakeSession({ folder, serverIds: [] });
	const createRepository = vi.fn(async (name: string) => ({
		fullName: `ada/${name}`,
		defaultBranch: "main",
		cloneUrl: bare,
		sshUrl: bare,
	}));
	const plan = await turn(session, "u1", env, { createRepository }).plan(
		"turn-1",
	);
	expect(plan.repository).toEqual({ kind: "new", suggestedName: "app" });
	await turn(session, "u2", env, { createRepository }).move({
		planId: plan.planId,
		turnId: "turn-2",
		repositoryName: "my-app",
	});
	expect(yes.mock.calls[0]?.[0]).toMatchObject({
		repository: "my-app",
		newRepository: true,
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
	const createRepository = async () => {
		throw new Error("gh is not signed in.");
	};
	const plan = await turn(session, "u1", env, { createRepository }).plan(
		"turn-1",
	);
	await expect(
		turn(session, "u2", env, { createRepository }).move({
			planId: plan.planId,
			turnId: "turn-2",
		}),
	).rejects.toThrow(/gh is not signed in/);
});

it("carries a canvas the chat showed, whole and with its revision, in the history upload", async () => {
	const { folder, env } = await computer();
	const { session, calls } = fakeSession({ folder, serverIds: ["u0"] });
	// A large page (a real mockup is hundreds of KB) and a second revision.
	const page = `<!doctype html><p>${"canvas-marker ".repeat(20_000)}</p>`;
	const canvas = (id: string, revision: number) => ({
		kind: "canvas",
		id,
		title: "Pricing page",
		revision,
		html: page,
	});
	const withCanvases = {
		items: () =>
			recorded([
				...LOCAL_ITEMS.slice(0, 4),
				canvas("c1", 1),
				canvas("c2", 2),
				...LOCAL_ITEMS.slice(4),
			]),
		markMoved: marked,
	};
	const plan = await turn(session, "u1", env, {
		history: withCanvases,
	}).plan("turn-1");
	await turn(session, "u2", env, { history: withCanvases }).move({
		planId: plan.planId,
		turnId: "turn-2",
		secrets: ["TOKEN"],
	});
	const sent = calls
		.filter((call) => call.op === "deviceMoveHistory")
		.flatMap(
			(call) => (call.args as { items: Record<string, unknown>[] }).items,
		);
	const canvases = sent.filter((entry) => entry.kind === "canvas");
	expect(canvases.map((entry) => [entry.title, entry.revision])).toEqual([
		["Pricing page", 1],
		["Pricing page", 2],
	]);
	expect(canvases.every((entry) => entry.html === page)).toBe(true);
});

it("a push that gets stuck is stopped, says so in one line, and leaves the chat on this computer", async () => {
	const { folder, bare, env } = await computer();
	const { session, calls } = fakeSession({ folder, serverIds: [] });
	fs.writeFileSync(
		path.join(folder, ".git/hooks/pre-push"),
		"#!/bin/sh\nexec sleep 60\n",
		{ mode: 0o755 },
	);
	const stuck = { ...env, YTIMESY_PUSH_QUIET_MS: "1000" };
	const plan = await turn(session, "u1", stuck).plan("turn-1");
	const started = Date.now();
	const failure = await turn(session, "u2", stuck)
		.move({ planId: plan.planId, turnId: "turn-2" })
		.catch((error) => error);
	expect(Date.now() - started).toBeLessThan(15_000);
	expect(failure.message).toBe(
		"The push was stopped: no progress for 1 minute, git may be waiting for a sign-in. The chat stays on this computer.",
	);
	expect(calls.map((call) => call.op)).not.toContain("deviceMoveHistory");
	expect(marked).not.toHaveBeenCalled();
	expect(branches(bare, env)).not.toContain(BRANCH);
});
