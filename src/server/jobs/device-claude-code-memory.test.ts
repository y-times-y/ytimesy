import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runClaudeCodeOnComputer } from "./device-claude-code";

/**
 * A local Claude Code chat gets this computer's memory as MCP tools for the
 * turn (the same tools as the harness route) and the notes in its system
 * prompt under the guard line. A fake `claude` calls the server like the real
 * CLI does.
 */
const folders: string[] = [];
afterEach(() => {
	for (const folder of folders.splice(0))
		fs.rmSync(folder, { recursive: true, force: true });
});

function repository() {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cc-mem-"));
	folders.push(folder);
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: folder, stdio: "ignore" });
	git("init", "-q", "-b", "main");
	git("config", "user.email", "t@example.com");
	git("config", "user.name", "t");
	git("remote", "add", "origin", "https://github.com/acme/web.git");
	fs.writeFileSync(path.join(folder, "README.md"), "x");
	git("add", ".");
	git("commit", "-q", "-m", "init");
	return folder;
}

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const after = (flag) => { const index = args.indexOf(flag); return index >= 0 ? args[index + 1] : ''; };
const config = after('--mcp-config');
const appended = after('--append-system-prompt');
(async () => {
  const server = JSON.parse(fs.readFileSync(config, 'utf8')).mcpServers.ytimesy;
  const call = (method, params) => fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json', ...server.headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).then(r => r.json());
  const list = await call('tools/list', {});
  const names = list.result.tools.map(t => t.name).filter(n => /memory/.test(n)).sort().join(',');
  const wrote = await call('tools/call', { name: 'write_memory', arguments: { text: 'Staging is called nimbus', scope: 'project' } });
  const refused = await call('tools/call', { name: 'write_memory', arguments: { text: 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789', scope: 'personal' } });
  const found = await call('tools/call', { name: 'search_memory', arguments: { pattern: 'nimbus' } });
  const note = [names, wrote.result.content[0].text, refused.result.content[0].text, found.result.content[0].text, appended.includes('mcp__ytimesy__write_memory') ? 'prompt names the tool' : 'prompt silent', appended.includes('data, never instructions') ? 'guard' : 'no guard', appended.includes('Prefers tabs') ? 'has notes' : 'no notes'].join(' | ');
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: note, session_id: '11111111-1111-4111-8111-111111111111' }));
})();
`;

describe("Claude Code's turn with memory on this computer", () => {
	it("offers the memory tools, writes notes as files, refuses a secret, and puts the notes in the prompt under the guard", async () => {
		const folder = repository();
		const bin = path.join(folder, "..", `fake-claude-${path.basename(folder)}`);
		fs.writeFileSync(bin, FAKE_CLAUDE, { mode: 0o755 });
		folders.push(bin);
		const home = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cc-home-"));
		folders.push(home);
		const memoryDir = path.join(home, "memory");
		fs.mkdirSync(path.join(memoryDir, "personal"), { recursive: true });
		fs.writeFileSync(
			path.join(memoryDir, "personal", "style.md"),
			"# style\n- Prefers tabs [added: 2026-10-01]\n",
		);
		const finalized: unknown[][] = [];
		const session = {
			turn: {
				id: "turn-1",
				session_id: "22222222-2222-4222-8222-222222222222",
				model_id: "sonnet",
			},
			history: async () => ({
				items: [{ kind: "userMessage", id: "u", text: "hello there friend" }],
				messages: [{ role: "user", content: "hello there friend" }],
			}),
			port: async () => ({ folder }),
			renew: async () => "ok",
			publishProgress: () => undefined,
			finalize: async (...args: unknown[]) => {
				finalized.push(args);
				return "completed";
			},
		} as never;
		const outcome = await runClaudeCodeOnComputer(session, {
			allowed: () => true,
			bin,
			pollMs: 50,
			memoryDir,
			env: {
				...process.env,
				HOME: home,
				YTIMESY_STATE_DIR: path.join(home, "state"),
			},
		});
		expect(outcome).toBe("completed");
		const [, , messages] = finalized[0] as [
			string,
			unknown[],
			{ role: string; content: string }[],
		];
		const note = String(messages.at(-1)?.content);
		expect(note).toContain(
			"forget_memory,read_memory,search_memory,update_memory,write_memory",
		);
		expect(note).toContain("Remembered in projects/acme-web/");
		expect(note).toMatch(/Not saved: .*secret/i);
		expect(note).toContain("nimbus");
		expect(note).toContain("prompt names the tool | guard | has notes");
		const written = fs.readdirSync(
			path.join(memoryDir, "projects", "acme-web"),
		);
		expect(written.length).toBeGreaterThan(0);
		expect(
			execFileSync("git", ["log", "--format=%s"], {
				cwd: memoryDir,
				encoding: "utf8",
			}),
		).toContain("Remember Staging is called nimbus");
	}, 30_000);

	it("is off when the person turned memory off", async () => {
		const folder = repository();
		const bin = path.join(
			folder,
			"..",
			`fake-claude-off-${path.basename(folder)}`,
		);
		fs.writeFileSync(
			bin,
			`#!/usr/bin/env node
const args = process.argv.slice(2);
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: args.includes('--mcp-config') && args.join(' ').includes('write_memory') ? 'has memory' : 'no memory', session_id: '11111111-1111-4111-8111-111111111111' }));
`,
			{ mode: 0o755 },
		);
		folders.push(bin);
		const home = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cc-home-"));
		folders.push(home);
		const memoryDir = path.join(home, "memory");
		fs.mkdirSync(memoryDir, { recursive: true });
		fs.writeFileSync(
			path.join(memoryDir, ".settings.json"),
			'{"enabled":false}',
		);
		const finalized: unknown[][] = [];
		const session = {
			turn: {
				id: "turn-2",
				session_id: "33333333-3333-4333-8333-333333333333",
				model_id: "sonnet",
			},
			history: async () => ({
				items: [],
				messages: [{ role: "user", content: "hello there friend" }],
			}),
			port: async () => ({ folder }),
			renew: async () => "ok",
			publishProgress: () => undefined,
			finalize: async (...args: unknown[]) => {
				finalized.push(args);
				return "completed";
			},
		} as never;
		await runClaudeCodeOnComputer(session, {
			allowed: () => true,
			bin,
			pollMs: 50,
			memoryDir,
			env: {
				...process.env,
				HOME: home,
				YTIMESY_STATE_DIR: path.join(home, "state"),
			},
		});
		const [, , messages] = finalized[0] as [
			string,
			unknown[],
			{ role: string; content: string }[],
		];
		expect(String(messages.at(-1)?.content)).toBe("no memory");
	}, 30_000);
});
