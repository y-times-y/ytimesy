import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { localChatBranch } from "../../domain/local-route";
import type {
	DeviceMoveAnswer,
	DeviceMoveRequest,
} from "../../domain/turn-box-protocol";
import {
	type DeviceMovePorts,
	deviceMove,
} from "../services/device-move-cloud";
import { clearMovePlans, deviceMoveToCloud } from "./device-move-to-cloud";
import { ensureChatWorktree } from "./device-workspace";
import { localOnlyPorts } from "./local-only-ports";

/**
 * Move to cloud for a chat that has NO server record (docs/design/local-only-chats.md,
 * 4.6): the real move tool, the computer's own ports, and the server's real
 * steps over an in-memory database. The chat is created in the cloud whole at
 * the move; a push that fails, a refused upload or a refused commit leaves the
 * server with nothing and the local chat as it was.
 */
let base: string;
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const SESSION = "abcdef12-0000-4000-8000-0000000000cc";
const BRANCH = localChatBranch(SESSION);
const SECRET_VALUE = "super-secret-value-123456";
const item = (kind: string, id: string, text: string) => ({ kind, id, text });
/** A message the person sent from the composer: only such a one approves. */
const said = (id: string, text: string) => ({
	...item("userMessage", id, text),
	sentBy: "person" as const,
});
const LOCAL_ITEMS = [
	said("u0", "hello"),
	item("agentMessage", "a0", "hi"),
	said("u1", "move this chat to the cloud"),
	item("agentMessage", "a1", "Here is the plan. Go ahead?"),
	said("u2", "yes, go ahead"),
];

async function computer(options: { pushWorks: boolean } = { pushWorks: true }) {
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-move-lo-")));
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
	git(folder, "remote", "add", "origin", "https://github.com/ada/app.git");
	if (options.pushWorks) {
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
	fs.writeFileSync(path.join(tree.directory, "work.txt"), "the chat's work\n");
	fs.writeFileSync(path.join(folder, "seed.csv"), "a,b\n1,2\n");
	fs.writeFileSync(
		path.join(folder, "key.txt"),
		"-----BEGIN PRIVATE KEY-----\nx\n",
	);
	fs.writeFileSync(path.join(folder, ".env"), `TOKEN=${SECRET_VALUE}\n`);
	return { folder, bare, env, git };
}

/** The server: the real move steps over an in-memory database. */
function server() {
	const world = {
		consent: true,
		projectResolves: true,
		staged: new Map<string, { position: number; item: unknown }[]>(),
		chats: new Map<
			string,
			{ branch: string; title: string; items: unknown[]; projectId: string }
		>(),
		secrets: [] as { name: string; value: string; projectId: string }[],
		requests: [] as DeviceMoveRequest[],
		stageFails: false,
	};
	const ports: DeviceMovePorts = {
		consent: async () => world.consent,
		stage: async ({ moveId, from, items }) => {
			if (world.stageFails) throw new Error("db down");
			const rows = world.staged.get(moveId) ?? [];
			items.forEach((value, i) => {
				rows[from + i] = { position: from + i, item: value };
			});
			world.staged.set(moveId, rows);
			return items.length;
		},
		commit: async ({ moveId, chatId, projectId, branch, title, count }) => {
			const rows = (world.staged.get(moveId) ?? []).filter(Boolean);
			if (rows.length !== count) return { ok: false, reason: "incomplete" };
			if (world.chats.has(chatId)) return { ok: false, reason: "chat-exists" };
			world.chats.set(chatId, {
				branch,
				title,
				projectId,
				items: rows.map((row) => row.item),
			});
			world.staged.delete(moveId);
			return { ok: true };
		},
		finish: async () => ({ ok: true, projectId: "p1" }),
		abort: async (_user, moveId) => world.staged.delete(moveId),
		projectForRepository: async () => {
			if (!world.projectResolves)
				throw new Error("The ytimesy GitHub app cannot see ada/app yet.");
			return { projectId: "p1" };
		},
		workspaceForProject: async () => ({ id: "w1" }),
		chatProject: async (_user, chatId) =>
			world.chats.get(chatId)?.projectId ?? null,
		saveSecret: async ({ name, value, projectId }) => {
			world.secrets.push({ name, value, projectId });
		},
		read: async () => null,
		machineWork: async () => ({ ok: true }),
		clearMachine: async () => ({ ok: true }),
		returnChat: async () => ({ ok: false, reason: "not-found" }),
		notify: () => {},
	};
	const move = async (
		request: DeviceMoveRequest,
	): Promise<DeviceMoveAnswer> => {
		world.requests.push(request);
		return deviceMove(ports, "u1", "mac-1", request);
	};
	return { world, move };
}

const marked = vi.fn();
const yes = vi.fn(async (_summary: unknown) => true);
beforeEach(() => {
	clearMovePlans();
	marked.mockClear();
	yes.mockReset();
	yes.mockResolvedValue(true);
});

/** The move tool of one turn of the chat, on the computer's own ports. */
function tool(
	itemsFrom: string,
	folder: string,
	env: NodeJS.ProcessEnv,
	move: (request: DeviceMoveRequest) => Promise<DeviceMoveAnswer>,
	history: NonNullable<Parameters<typeof deviceMoveToCloud>[0]["history"]> = {
		items: () =>
			LOCAL_ITEMS.map((value, position) => ({ position, item: value })),
		markMoved: marked,
	},
) {
	const ports = localOnlyPorts({
		userId: "u1",
		chatId: SESSION,
		facts: () => ({ folder, projectId: null, title: "Fix the redirect" }),
		move,
	});
	return deviceMoveToCloud({
		session: {
			turn: { session_id: SESSION },
			itemsFrom,
			isStandalone: true,
			port: (op: string, args: unknown) => ports(op as never, args as never),
		} as never,
		history,
		env,
		confirm: yes,
		createsChat: true,
	});
}

async function planThenMove(
	folder: string,
	env: NodeJS.ProcessEnv,
	move: (request: DeviceMoveRequest) => Promise<DeviceMoveAnswer>,
	options: { includeFiles?: string[]; secrets?: string[] } = {},
) {
	const plan = await tool("u1", folder, env, move).plan("turn-1");
	return tool("u2", folder, env, move).move({
		planId: plan.planId,
		turnId: "turn-2",
		includeFiles: options.includeFiles ?? ["seed.csv"],
		secrets: options.secrets ?? ["TOKEN"],
	});
}

it("counts the same messages in the plan, the computer's question and the result", async () => {
	const { folder, env } = await computer();
	const { world, move } = server();
	const call = {
		kind: "dynamicToolCall",
		id: "t0",
		tool: "bash",
		status: "completed",
		output: "ok",
	};
	const chat: unknown[] = [
		LOCAL_ITEMS[0],
		call,
		{ ...call, id: "t00" },
		LOCAL_ITEMS[1],
		// The turn that plans, so far.
		LOCAL_ITEMS[2],
	];
	const history = {
		items: () => chat.map((value, position) => ({ position, item: value })),
		markMoved: marked,
	};
	const plan = await tool("u1", folder, env, move, history).plan("turn-1");
	// hello, hi, "move this chat": a tool call is not a message.
	expect(plan.historyItems).toBe(3);
	chat.push(LOCAL_ITEMS[3], LOCAL_ITEMS[4]);
	const result = await tool("u2", folder, env, move, history).move({
		planId: plan.planId,
		turnId: "turn-2",
	});
	// And since: the plan it showed and the yes.
	expect(yes).toHaveBeenCalledWith(
		expect.objectContaining({ historyItems: 5 }),
	);
	expect(result.historyItems).toBe(5);
	expect(world.chats.get(SESSION)?.items).toHaveLength(7);
});

it("a command still running here is not running in the cloud chat, and the agent is told it goes on here", async () => {
	const { folder, env } = await computer();
	const { world, move } = server();
	const command = (id: string, background: Record<string, unknown>) => ({
		kind: "dynamicToolCall",
		id,
		tool: "bash",
		status: "completed",
		background: { id: `cmd-${id}`, startedAt: Date.now(), ...background },
	});
	const open = command("t1", { label: "pnpm dev" });
	const ended = command("t2", { label: "sleep 1", exitCode: 0, endedAt: 2 });
	const chat = [
		...LOCAL_ITEMS.slice(0, 2),
		open,
		ended,
		...LOCAL_ITEMS.slice(2),
	];
	const history = {
		items: () => chat.map((value, position) => ({ position, item: value })),
		markMoved: marked,
	};
	const plan = await tool("u1", folder, env, move, history).plan("turn-1");
	const result = await tool("u2", folder, env, move, history).move({
		planId: plan.planId,
		turnId: "turn-2",
	});
	const sent = world.chats.get(SESSION)?.items as typeof chat;
	expect(sent.find(({ id }) => id === "t1")).toMatchObject({
		background: {
			label: "pnpm dev",
			exitCode: "interrupted",
			endedAt: expect.any(Number),
		},
	});
	expect(sent.find(({ id }) => id === "t2")).toEqual(ended);
	expect(result.stillRunningHere).toEqual(["pnpm dev"]);
	// This computer's own record still says it runs, as it does.
	expect(open.background).not.toHaveProperty("exitCode");
});

it("creates the cloud chat at the move, whole, in the pushed repository's project, with only the approved file and the secret by name", async () => {
	const { folder, bare, env } = await computer();
	const { world, move } = server();
	const result = await planThenMove(folder, env, move);
	expect(result).toMatchObject({ moved: true, branch: BRANCH, secrets: 1 });
	// The chat exists on the server with the computer's own chat id, branch and history.
	const created = world.chats.get(SESSION);
	expect(created).toMatchObject({
		branch: BRANCH,
		title: "Fix the redirect",
		projectId: "p1",
	});
	// Its history and the "yes" that moved it; the rest of that turn follows when it ends.
	expect(created?.items).toEqual(LOCAL_ITEMS);
	expect(result.historyItems).toBe(5);
	// Nothing is left staged, and the local copy became a snapshot.
	expect(world.staged.size).toBe(0);
	expect(marked).toHaveBeenCalledWith(SESSION, { after: "a1" });
	// The branch reached the remote with the approved file, never the unapproved ones.
	const tree = execFileSync("git", ["ls-tree", "-r", "--name-only", BRANCH], {
		cwd: bare,
		env,
		encoding: "utf8",
	});
	expect(tree).toContain("seed.csv");
	expect(tree).not.toContain("key.txt");
	expect(tree).not.toContain(".env");
	// The secret reached the project by name and value; the tool's answer holds neither.
	expect(world.secrets).toEqual([
		{ name: "TOKEN", value: SECRET_VALUE, projectId: "p1" },
	]);
	expect(JSON.stringify(result)).not.toContain(SECRET_VALUE);
	// The confirmation named the secret, never its value.
	expect(JSON.stringify(yes.mock.calls)).not.toContain(SECRET_VALUE);
	// The server saw only the move's steps, in order: history first, then the commit, then the secret.
	expect(world.requests.map((r) => r.op)).toEqual([
		"stage",
		"commit",
		"secret",
	]);
});

it("a declined confirmation sends nothing to the server and moves nothing", async () => {
	const { folder, bare, env } = await computer();
	const { world, move } = server();
	yes.mockResolvedValue(false);
	await expect(planThenMove(folder, env, move)).rejects.toThrow(/declined/i);
	expect(world.requests).toEqual([]);
	expect(world.chats.size).toBe(0);
	expect(marked).not.toHaveBeenCalled();
	expect(
		execFileSync("git", ["branch", "--list"], {
			cwd: bare,
			env,
			encoding: "utf8",
		}),
	).not.toContain(BRANCH);
});

it("a push that fails leaves nothing on the server: no history, no chat, no project", async () => {
	const { folder, env } = await computer({ pushWorks: false });
	const { world, move } = server();
	await expect(planThenMove(folder, env, move)).rejects.toThrow(
		/push did not work|No remote|stays on this computer/i,
	);
	expect(world.requests).toEqual([]);
	expect(world.staged.size).toBe(0);
	expect(world.chats.size).toBe(0);
	expect(marked).not.toHaveBeenCalled();
});

it("an upload the server refuses (no consent) leaves nothing staged or created, and the local chat is as it was", async () => {
	const { folder, env } = await computer();
	const { world, move } = server();
	world.consent = false;
	await expect(planThenMove(folder, env, move)).rejects.toThrow(
		/Choose whether ytimesy may keep this chat in the cloud/,
	);
	expect(world.staged.size).toBe(0);
	expect(world.chats.size).toBe(0);
	expect(world.secrets).toEqual([]);
	expect(marked).not.toHaveBeenCalled();
});

it("a refused commit drops the staged history and says why; the chat stays local", async () => {
	const { folder, env } = await computer();
	const { world, move } = server();
	world.projectResolves = false;
	await expect(planThenMove(folder, env, move)).rejects.toThrow(
		/GitHub app cannot see/,
	);
	expect(world.staged.size).toBe(0);
	expect(world.chats.size).toBe(0);
	expect(marked).not.toHaveBeenCalled();
	// History went up and the commit was refused; the server dropped the stage itself
	// (the computer sends no abort for a commit it already got an answer to).
	expect(world.requests.map((r) => r.op)).toEqual(["stage", "commit"]);
});

it("a server failure while staging drops what had been staged", async () => {
	const { folder, env } = await computer();
	const { world, move } = server();
	world.stageFails = true;
	await expect(planThenMove(folder, env, move)).rejects.toThrow();
	expect(world.staged.size).toBe(0);
	expect(world.chats.size).toBe(0);
	expect(marked).not.toHaveBeenCalled();
});
