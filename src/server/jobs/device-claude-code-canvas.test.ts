import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { CanvasItem } from "#/domain/session-item";
import { runClaudeCodeOnComputer } from "./device-claude-code";

/**
 * A local Claude Code chat gets the canvas tool as an MCP tool for the turn
 * (the same tool as the harness route), and what it shows becomes the chat's
 * canvas card in the turn's items. A fake `claude` calls the server like the
 * real CLI does.
 */
const folders: string[] = [];
afterEach(() => {
	for (const folder of folders.splice(0))
		fs.rmSync(folder, { recursive: true, force: true });
});

function repository() {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cc-canvas-"));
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
const config = after('--mcp-config');
const appended = after('--append-system-prompt');
(async () => {
  const server = JSON.parse(fs.readFileSync(config, 'utf8')).mcpServers.ytimesy;
  const call = (method, params) => fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json', ...server.headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).then(r => r.json());
  const list = await call('tools/list', {});
  const names = list.result.tools.map(t => t.name).join(',');
  const html = '<div data-yt-chart=\\'{"type":"bar","x":["a","b"],"series":[{"name":"n","y":[1,2]}]}\\'></div>';
  const first = await call('tools/call', { name: 'canvas', arguments: { title: 'Sales chart', html } });
  const second = await call('tools/call', { name: 'canvas', arguments: { title: 'Sales  chart', html: '<script>var = ;</script><p>x</p>' } });
  const note = names + ' | ' + first.result.content[0].text + ' | ' + second.result.content[0].text + ' | prompt ' + (appended.includes('mcp__ytimesy__canvas') ? 'names the tool' : 'silent') + (appended.includes('Showing visuals') ? ' and has the visuals block' : '');
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: note, session_id: '11111111-1111-4111-8111-111111111111' }));
})();
`;

describe("Claude Code's turn with the canvas", () => {
	it("offers the canvas, numbers revisions, self-checks, and keeps the card in the turn's items", async () => {
		const folder = repository();
		const bin = path.join(folder, "..", `fake-claude-${path.basename(folder)}`);
		fs.writeFileSync(bin, FAKE_CLAUDE, { mode: 0o755 });
		folders.push(bin);
		const home = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cc-home-"));
		folders.push(home);
		const finalized: unknown[][] = [];
		const session = {
			turn: {
				id: "turn-1",
				session_id: "22222222-2222-4222-8222-222222222222",
				model_id: "sonnet",
			},
			history: async () => ({
				items: [],
				messages: [{ role: "user", content: "chart these" }],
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
			env: {
				...process.env,
				HOME: home,
				YTIMESY_STATE_DIR: path.join(home, "state"),
			},
		});
		expect(outcome).toBe("completed");
		const [, items, messages] = finalized[0] as [
			string,
			{ kind: string }[],
			{ role: string; content: string }[],
		];
		const canvases = items.filter(
			(item): item is CanvasItem => item.kind === "canvas",
		);
		// The same title (whitespace folded) is one canvas, two revisions, whole html.
		expect(canvases.map((item) => [item.title, item.revision])).toEqual([
			["Sales chart", 1],
			["Sales chart", 2],
		]);
		expect(canvases[0]?.html).toContain("data-yt-chart");
		// No raw call card for the canvas calls.
		expect(JSON.stringify(items)).not.toContain('"tool":"canvas"');
		const note = String(messages.at(-1)?.content);
		expect(note).toContain("canvas");
		expect(note).toContain(
			"Shown to the user as canvas 'Sales chart' (revision 1)",
		);
		expect(note).toContain("(revision 2)");
		// The second page's script does not parse: the agent is told.
		expect(note).toContain("syntax error");
		expect(note).toContain("names the tool and has the visuals block");
	}, 30_000);
});
