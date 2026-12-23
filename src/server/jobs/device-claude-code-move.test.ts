import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runClaudeCodeOnComputer } from "./device-claude-code";
import { clearMovePlans, type MoveSummary } from "./device-move-to-cloud";

/**
 * A chat on Claude Code moves to the cloud with the same tool, approval and
 * native question as our own agent's turn. A fake `claude` calls the server
 * as the real CLI does: the plan when asked to move, the move on the yes.
 */
const SESSION = "abcdef12-0000-4000-8000-0000000000dd";
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const after = (flag) => { const index = args.indexOf(flag); return index >= 0 ? args[index + 1] : ''; };
let prompt = '';
process.stdin.on('data', (c) => { prompt += c; });
process.stdin.on('end', async () => {
  const server = JSON.parse(fs.readFileSync(after('--mcp-config'), 'utf8')).mcpServers.ytimesy;
  const call = (method, params) => fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json', ...server.headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).then(r => r.json());
  const names = (await call('tools/list', {})).result.tools.map(t => t.name);
  const input = prompt.includes('move') ? { action: 'plan' } : { action: 'move', planId: fs.readFileSync(process.env.PLAN_FILE, 'utf8'), includeFiles: [], secrets: [] };
  const answer = (await call('tools/call', { name: 'move_to_cloud', arguments: input })).result.content[0].text;
  try { const id = JSON.parse(answer).planId; if (id) fs.writeFileSync(process.env.PLAN_FILE, id); } catch {}
  const result = JSON.stringify({ offered: names.includes('move_to_cloud'), named: after('--append-system-prompt').includes('move_to_cloud'), limit: process.env.MCP_TOOL_TIMEOUT || '', answer });
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result, session_id: '11111111-1111-4111-8111-111111111111' }));
});
`;

let base: string;
beforeEach(() => {
	clearMovePlans();
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-cc-mv-")));
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

function computer() {
	const env = {
		...process.env,
		HOME: base,
		YTIMESY_STATE_DIR: path.join(base, "state"),
		PLAN_FILE: path.join(base, "plan"),
		GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
		GIT_CONFIG_NOSYSTEM: "1",
	};
	fs.writeFileSync(
		path.join(base, "gitconfig"),
		"[user]\n\tname = Ada\n\temail = ada@example.com\n",
	);
	const git = (cwd: string, ...args: string[]) =>
		execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
	const bare = path.join(base, "remote.git");
	const folder = path.join(base, "app");
	fs.mkdirSync(bare);
	fs.mkdirSync(folder);
	git(bare, "init", "--quiet", "--bare", "-b", "main");
	git(folder, "init", "--quiet", "-b", "main");
	fs.writeFileSync(path.join(folder, "README.md"), "# app\n");
	git(folder, "add", ".");
	git(folder, "commit", "--quiet", "-m", "first");
	const url = "https://github.com/ada/app.git";
	git(folder, "remote", "add", "origin", url);
	git(folder, "config", `url.${bare}.insteadOf`, url);
	git(folder, "push", "--quiet", "origin", "main");
	const bin = path.join(base, "claude");
	fs.writeFileSync(bin, FAKE_CLAUDE, { mode: 0o755 });
	return {
		env,
		bin,
		folder,
		branches: () => git(bare, "branch", "--format=%(refname:short)"),
	};
}

const ITEMS = [
	{ kind: "userMessage", id: "u0", text: "hello" },
	{ kind: "agentMessage", id: "a0", text: "hi" },
	{ kind: "userMessage", id: "u1", text: "move this chat to the cloud" },
	{ kind: "agentMessage", id: "a1", text: "Here is the plan. Go ahead?" },
	{ kind: "userMessage", id: "u2", text: "yes, go ahead", sentBy: "person" },
];

async function turn(
	mac: ReturnType<typeof computer>,
	input: {
		starts: "u1" | "u2";
		confirm?: (summary: MoveSummary) => Promise<boolean>;
		parent?: string;
	},
) {
	const ops: string[] = [];
	const marked = vi.fn();
	const upto = ITEMS.findIndex((item) => item.id === input.starts) + 1;
	const items = ITEMS.slice(0, upto);
	const finalized: unknown[][] = [];
	const session = {
		turn: {
			id: `turn-${input.starts}`,
			session_id: SESSION,
			model_id: "haiku",
		},
		itemsFrom: input.starts,
		history: async () => ({
			items,
			messages: items.map((item) => ({
				role: item.kind === "userMessage" ? "user" : "assistant",
				content: item.text,
			})),
		}),
		port: async (op: string, args: { items?: unknown[] }) => {
			ops.push(op);
			if (op === "devicePlacement") return { folder: mac.folder };
			if (op === "sessionMetadata")
				return { id: SESSION, parentSessionId: input.parent ?? null };
			if (op === "deviceMoveState") return { ids: [], contentHome: "device" };
			if (op === "deviceMoveHistory") return { written: args.items?.length };
			if (op === "deviceMoveCommit") return { placed: true };
			return null;
		},
		renew: async () => "ok",
		contentStaysHereNow: () => true,
		hasLocalHelpers: () => false,
		publishProgress: () => undefined,
		finalize: async (...args: unknown[]) => {
			finalized.push(args);
			return "completed";
		},
	};
	await runClaudeCodeOnComputer(session as never, {
		allowed: () => true,
		bin: mac.bin,
		env: mac.env,
		pollMs: 50,
		history: {
			items: () => items.map((item, position) => ({ position, item })),
			markMoved: marked,
		},
		...(input.confirm ? { confirmMove: input.confirm } : {}),
	});
	const [, , messages] = finalized[0] as [
		string,
		unknown[],
		{ content: string }[],
	];
	return {
		...(JSON.parse(String(messages.at(-1)?.content)) as {
			offered: boolean;
			named: boolean;
			limit: string;
			answer: string;
		}),
		sent: ops.filter((op) => /^deviceMove(History|Commit)$/.test(op)),
		marked,
	};
}

describe("a Claude Code chat on this computer moves to the cloud", () => {
	it("plans with nothing sent, then moves only after the yes and the native question", async () => {
		const mac = computer();
		const plan = await turn(mac, { starts: "u1" });
		expect(plan).toMatchObject({ offered: true, named: true, sent: [] });
		expect(JSON.parse(plan.answer)).toMatchObject({
			ok: true,
			repository: { kind: "project", name: "ada/app" },
			historyItems: 3,
		});
		expect(mac.branches()).toBe("main");
		const asked: MoveSummary[] = [];
		const move = await turn(mac, {
			starts: "u2",
			confirm: async (summary) => {
				asked.push(summary);
				expect(mac.branches()).toBe("main");
				return true;
			},
		});
		expect(asked).toHaveLength(1);
		expect(asked[0]).toMatchObject({ repository: "ada/app", historyItems: 4 });
		expect(JSON.parse(move.answer)).toMatchObject({ ok: true, moved: true });
		expect(move.sent).toEqual(["deviceMoveHistory", "deviceMoveCommit"]);
		// The server holds this chat already: no rest of the turn is kept for it.
		expect(move.marked).toHaveBeenCalledWith(SESSION, undefined);
		expect(mac.branches()).toContain("ytimesy/local-abcdef12");
		// The person may take their time at the Mac's question.
		expect(Number(move.limit)).toBeGreaterThanOrEqual(60 * 60_000);
	}, 30_000);

	it("sends nothing when the person declines, or where no native question can be asked", async () => {
		for (const confirm of [async () => false, undefined]) {
			const mac = computer();
			await turn(mac, { starts: "u1" });
			const move = await turn(mac, {
				starts: "u2",
				...(confirm ? { confirm } : {}),
			});
			expect(JSON.parse(move.answer)).toMatchObject({ ok: false });
			expect(move.answer).toMatch(/Nothing was sent/);
			expect(move.sent).toEqual([]);
			expect(mac.branches()).toBe("main");
			fs.rmSync(base, { recursive: true, force: true });
			fs.mkdirSync(base);
		}
	}, 30_000);

	it("is not offered to a helper's chat", async () => {
		const helper = await turn(computer(), { starts: "u1", parent: "lead" });
		expect(helper).toMatchObject({ offered: false, named: false });
		expect(helper.answer).toBe("Unknown tool.");
	}, 30_000);
});
