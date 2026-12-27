import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { SessionItem } from "#/domain/session-item";
import { runClaudeCodeOnComputer } from "./device-claude-code";

/**
 * A Claude Code chat on a computer changes its own model with the same tool,
 * line and question as our own agent's turn. A fake `claude` calls the turn's
 * loopback server as the real CLI does.
 */
const SESSION = "abcdef12-0000-4000-8000-0000000000ee";
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const after = (flag) => { const index = args.indexOf(flag); return index >= 0 ? args[index + 1] : ''; };
process.stdin.resume();
process.stdin.on('end', async () => {
  const server = JSON.parse(fs.readFileSync(after('--mcp-config'), 'utf8')).mcpServers.ytimesy;
  const call = (method, params) => fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json', ...server.headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).then(r => r.json());
  const tools = (await call('tools/list', {})).result.tools;
  const tool = tools.find(t => t.name === 'change_model');
  const answer = tool ? (await call('tools/call', { name: 'change_model', arguments: { model: 'local/codex/gpt-6-luna', reasoning: 'high' } })).result.content[0].text : '';
  const result = JSON.stringify({ names: tools.map(t => t.name), fields: Object.keys(tool?.inputSchema?.properties ?? {}), named: after('--append-system-prompt').includes('change_model'), answer });
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result, session_id: '11111111-1111-4111-8111-111111111111' }));
});
`;

let base: string;
beforeEach(() => {
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-cc-om-")));
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

function computer() {
	const env = {
		...process.env,
		HOME: base,
		YTIMESY_STATE_DIR: path.join(base, "state"),
		GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
		GIT_CONFIG_NOSYSTEM: "1",
	};
	fs.writeFileSync(
		path.join(base, "gitconfig"),
		"[user]\n\tname = Ada\n\temail = ada@example.com\n",
	);
	const git = (cwd: string, ...args: string[]) =>
		execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
	const folder = path.join(base, "app");
	fs.mkdirSync(folder);
	git(folder, "init", "--quiet", "-b", "main");
	fs.writeFileSync(path.join(folder, "README.md"), "# app\n");
	git(folder, "add", ".");
	git(folder, "commit", "--quiet", "-m", "first");
	const bin = path.join(base, "claude");
	fs.writeFileSync(bin, FAKE_CLAUDE, { mode: 0o755 });
	return { env, bin, folder };
}

async function turn(over: { answer: unknown; parent?: string; role?: string }) {
	const mac = computer();
	const asked: unknown[] = [];
	const finalized: unknown[][] = [];
	const items = [
		{ kind: "userMessage", id: "u1", text: "go", sentBy: "person" },
	];
	const session = {
		turn: {
			id: "turn-1",
			session_id: SESSION,
			model_id: "haiku",
			settings: { reasoning: "low" },
		},
		itemsFrom: "u1",
		history: async () => ({
			items,
			messages: [{ role: "user", content: "go" }],
		}),
		port: async (op: string, args: unknown) => {
			if (op === "devicePlacement") return { folder: mac.folder };
			if (op === "sessionMetadata")
				return {
					id: SESSION,
					parentSessionId: over.parent ?? null,
					agentRole: over.role ?? null,
				};
			if (op === "deviceModels") return { models: [] };
			if (op === "ownModel") {
				asked.push(args);
				return over.answer;
			}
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
	});
	const [, shown, messages] = finalized[0] as [
		string,
		SessionItem[],
		{ content: string }[],
	];
	return {
		asked,
		shown,
		...(JSON.parse(String(messages.at(-1)?.content)) as {
			names: string[];
			fields: string[];
			named: boolean;
			answer: string;
		}),
	};
}

const CHANGED = {
	changed: true,
	next: "From your next turn.",
	modelChange: {
		modelId: "local/codex/gpt-6-luna",
		harness: "api",
		label: "Luna",
		reasoning: "high",
		at: 5,
	},
};

it("changes its own model and leaves one quiet line", async () => {
	const done = await turn({ answer: CHANGED });
	expect(done.names).toContain("agent_models");
	expect(done.named).toBe(true);
	expect(done.fields).toContain("continue");
	expect(done.asked).toEqual([
		{
			request: { model: "local/codex/gpt-6-luna", reasoning: "high" },
			running: { reasoning: "low" },
		},
	]);
	expect(done.answer).toContain("From your next turn.");
	expect(done.shown.filter((item) => item.kind === "notice")).toEqual([
		expect.objectContaining({
			message: "Model changed to Luna · high by the agent",
			modelChange: CHANGED.modelChange,
		}),
	]);
}, 30_000);

it("a paid model shows the person the question instead", async () => {
	const done = await turn({
		answer: {
			asked: true,
			endsTurn: true,
			paidModel: { id: "local/openai/gpt-6-sol", label: "Sol" },
			questions: [
				{
					question: "Use Sol?",
					header: "Model",
					options: [
						{ label: "Yes", description: "Go" },
						{ label: "No", description: "Stay" },
					],
				},
			],
		},
	});
	expect(done.shown).toContainEqual(
		expect.objectContaining({
			kind: "userQuestion",
			paidModel: { id: "local/openai/gpt-6-sol", label: "Sol" },
		}),
	);
}, 30_000);

it("a helper has it without `continue`; a checker has none", async () => {
	const helper = await turn({
		answer: CHANGED,
		parent: "lead",
		role: "researcher",
	});
	expect(helper.fields.sort()).toEqual(["model", "reasoning"]);
	fs.rmSync(base, { recursive: true, force: true });
	fs.mkdirSync(base);
	const checker = await turn({
		answer: CHANGED,
		parent: "lead",
		role: "checker",
	});
	expect(checker.names).not.toContain("change_model");
	expect(checker.named).toBe(false);
}, 30_000);
