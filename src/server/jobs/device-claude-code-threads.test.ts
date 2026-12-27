import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { agentRequestText } from "#/domain/agent-exchange";
import { askAboutPaidModel } from "../services/paid-model-ask";
import { runClaudeCodeOnComputer } from "./device-claude-code";

const folders: string[] = [];
afterEach(() => {
	for (const folder of folders.splice(0))
		fs.rmSync(folder, { recursive: true, force: true });
});

function repository() {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cc-threads-"));
	folders.push(folder);
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: folder, stdio: "ignore" });
	git("init", "-q", "-b", "main");
	git("config", "user.email", "t@example.com");
	git("config", "user.name", "t");
	fs.writeFileSync(path.join(folder, "README.md"), "x");
	git("add", ".");
	git("commit", "-q", "-m", "init");
	return folder;
}

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const after = (flag) => { const index = args.indexOf(flag); return index >= 0 ? args[index + 1] : ''; };
(async () => {
  const server = JSON.parse(fs.readFileSync(after('--mcp-config'), 'utf8')).mcpServers.ytimesy;
  const call = (method, params) => fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json', ...server.headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).then(r => r.json());
  const names = (await call('tools/list', {})).result.tools.map(t => t.name).filter(n => /_thread$/.test(n)).sort();
  const said = [];
  if (names.includes('read_thread')) said.push((await call('tools/call', { name: 'read_thread', arguments: { id: 'Build the API' } })).result.content[0].text);
  if (names.includes('message_thread')) said.push((await call('tools/call', { name: 'message_thread', arguments: { id: 'Build the API', text: 'Which route?' } })).result.content[0].text);
  const result = JSON.stringify({ names, said, named: after('--append-system-prompt').includes('message_thread'), native: after('--disallowedTools').includes('SendMessage') });
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result, session_id: '11111111-1111-4111-8111-111111111111' }));
})();
`;

/** One turn of a fake `claude` that calls the thread tools as the real CLI would. */
async function turn(
	parent: string | null,
	asked = "ask the API thread",
	answer: unknown = "Sent",
) {
	const folder = repository();
	const bin = path.join(folder, "..", `fake-claude-${path.basename(folder)}`);
	fs.writeFileSync(bin, FAKE_CLAUDE, { mode: 0o755 });
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cc-home-"));
	folders.push(bin, home);
	const finalized: unknown[][] = [];
	const sent: unknown[] = [];
	const outcome = await runClaudeCodeOnComputer(
		{
			turn: { id: randomUUID(), session_id: randomUUID(), model_id: "sonnet" },
			history: async () => ({
				items: [{ kind: "userMessage", id: "u1", text: asked }],
				messages: [{ role: "user", content: asked }],
			}),
			localWakes: null,
			hasLocalHelpers: () => false,
			contentStaysHereNow: () => false,
			port: async (op: string, args: { id?: string }) => {
				if (op === "peerThread") return `Read ${args.id}`;
				if (op === "peerSend") {
					sent.push(args);
					return answer;
				}
				return op === "sessionMetadata"
					? { parentSessionId: parent, agentRole: null }
					: { folder };
			},
			renew: async () => "ok",
			publishProgress: () => undefined,
			finalize: async (...args: unknown[]) => {
				finalized.push(args);
				return "completed";
			},
		} as never,
		{
			allowed: () => true,
			bin,
			pollMs: 50,
			env: {
				...process.env,
				HOME: home,
				YTIMESY_STATE_DIR: path.join(home, "state"),
			},
		},
	);
	expect(outcome).toBe("completed");
	const messages = finalized[0]?.[2] as { content: string }[];
	return {
		sent,
		items: finalized[0]?.[1] as { kind: string }[],
		reply: JSON.parse(String(messages.at(-1)?.content)),
	};
}

it("gives a Claude Code chat on a computer the project's other threads, in place of its own session messages", async () => {
	const { sent, reply } = await turn(null);
	expect(reply).toEqual({
		names: ["message_thread", "read_thread"],
		said: ['"Read Build the API"', "Sent"],
		named: true,
		native: true,
	});
	expect(sent).toEqual([
		expect.objectContaining({ id: "Build the API", mode: "queue", hop: 1 }),
	]);
}, 30_000);

it("a turn another thread's message started goes on in that exchange", async () => {
	const { sent } = await turn(
		null,
		agentRequestText(
			{ kind: "thread", title: "Build the API", id: "t1" },
			"Is the page ready?",
			{ exchangeId: "here-x1", hop: 1 },
		),
	);
	expect(sent).toEqual([
		expect.objectContaining({ exchangeId: "here-x1", hop: 2 }),
	]);
}, 30_000);

it("shows the person the question about a thread on a paid key", async () => {
	const { items, reply } = await turn(
		null,
		undefined,
		askAboutPaidModel(
			{
				id: "local/anthropic/claude-opus-5-5",
				label: "Claude Opus 5.5",
				route: "This computer",
				billing: "key",
			},
			"Build the API",
		),
	);
	expect(reply.said[1]).toContain("Nothing ran yet");
	expect(items).toContainEqual(
		expect.objectContaining({
			kind: "userQuestion",
			paidModel: {
				id: "local/anthropic/claude-opus-5-5",
				label: "Claude Opus 5.5",
			},
		}),
	);
}, 30_000);

it("offers them to no helper", async () => {
	expect((await turn("a-parent")).reply).toMatchObject({
		names: [],
		named: false,
	});
}, 30_000);
