import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BrowserCall, LocalBrowserLink } from "#/domain/local-browser";
import { runClaudeCodeOnComputer } from "./device-claude-code";

/**
 * Claude Code on this computer gets the built-in browser as MCP tools for the
 * turn: the runner starts a loopback server, hands the CLI a private config
 * file, and ends both when the turn ends. A fake `claude` stands in for the
 * CLI: it reads --mcp-config like the real one and calls the server.
 */
const folders: string[] = [];
afterEach(() => {
	for (const folder of folders.splice(0))
		fs.rmSync(folder, { recursive: true, force: true });
});

function repository() {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cc-browser-"));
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
  let note = 'no config';
  if (config) {
    const server = JSON.parse(fs.readFileSync(config, 'utf8')).mcpServers.ytimesy;
    const call = (method, params) => fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json', ...server.headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).then(r => r.json());
    const list = await call('tools/list', {});
    const opened = await call('tools/call', { name: 'browser_open', arguments: { url: 'http://localhost:3000/' } });
    note = list.result.tools.length + ' tools; ' + opened.result.content[0].text + '; prompt mentions ' + (appended.includes('mcp__ytimesy__browser_open') ? 'prefixed tools' : 'nothing') + '; config ' + config;
  }
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: note, session_id: '11111111-1111-4111-8111-111111111111' }));
})();
`;

function session(folder: string) {
	const finalized: unknown[][] = [];
	return {
		finalized,
		value: {
			turn: {
				id: "turn-1",
				session_id: "22222222-2222-4222-8222-222222222222",
				model_id: "sonnet",
			},
			history: async () => ({
				items: [],
				messages: [{ role: "user", content: "check the page" }],
			}),
			port: async () => ({ folder }),
			renew: async () => "ok",
			publishProgress: () => undefined,
			finalize: async (...args: unknown[]) => {
				finalized.push(args);
				return "completed";
			},
		} as never,
	};
}

describe("Claude Code's turn with the built-in browser", () => {
	it("offers the browser as MCP tools for the turn and ends them with it", async () => {
		const folder = repository();
		const bin = path.join(folder, "..", `fake-claude-${path.basename(folder)}`);
		fs.writeFileSync(bin, FAKE_CLAUDE, { mode: 0o755 });
		folders.push(bin);
		// Another turn's config file, as a test file running in parallel would leave one in the shared temp folder.
		const decoy = path.join(
			os.tmpdir(),
			`ytimesy-browser-mcp-decoy-${process.pid}`,
		);
		fs.writeFileSync(decoy, "{}");
		folders.push(decoy);
		const calls: BrowserCall[] = [];
		let ended = 0;
		let started: { chat: string; turn: string } | undefined;
		const browser: LocalBrowserLink = {
			turn: (chat, turn) => {
				started = { chat, turn };
				return {
					call: async (call) => {
						calls.push(call);
						return { url: "http://localhost:3000/", title: "App" };
					},
					end: () => {
						ended++;
					},
				};
			},
		};
		const home = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cc-home-"));
		folders.push(home);
		const fake = session(folder);
		const outcome = await runClaudeCodeOnComputer(fake.value, {
			allowed: () => true,
			bin,
			browser,
			pollMs: 50,
			env: {
				...process.env,
				HOME: home,
				YTIMESY_STATE_DIR: path.join(home, "state"),
			},
		});
		expect(outcome).toBe("completed");
		expect(started).toEqual({
			chat: "22222222-2222-4222-8222-222222222222",
			turn: "turn-1",
		});
		expect(calls).toEqual([{ action: "open", url: "http://localhost:3000/" }]);
		expect(ended).toBe(1);
		// The CLI saw the tools and the prompt line that names them.
		expect(JSON.stringify(fake.finalized[0])).toContain("tools;");
		expect(JSON.stringify(fake.finalized[0])).toContain("prefixed tools");
		// Its own private config file (the one the CLI was handed) is gone with the turn. Other
		// turns' files in the shared temp folder (another test file running at the same time)
		// are not this turn's to judge.
		const used = /config (\S+?)"/.exec(JSON.stringify(fake.finalized[0]))?.[1];
		expect(used).toBeTruthy();
		expect(fs.existsSync(used as string)).toBe(false);
		expect(fs.existsSync(decoy)).toBe(true);
	}, 30_000);

	it("starts the CLI without the browser when the app has none", async () => {
		const folder = repository();
		const bin = path.join(folder, "..", `fake-claude-${path.basename(folder)}`);
		fs.writeFileSync(bin, FAKE_CLAUDE, { mode: 0o755 });
		folders.push(bin);
		const home = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cc-home-"));
		folders.push(home);
		const fake = session(folder);
		await runClaudeCodeOnComputer(fake.value, {
			allowed: () => true,
			bin,
			pollMs: 50,
			env: {
				...process.env,
				HOME: home,
				YTIMESY_STATE_DIR: path.join(home, "state"),
			},
		});
		// Only the canvas, the two inline page tools, ask_user, open_customize, request_push_approval, move_to_cloud, view_image, read_thread, message_thread, change_model and its agent_models list are on the server then: the browser's tools are not.
		expect(JSON.stringify(fake.finalized[0])).toContain(
			"12 tools; Unknown tool",
		);
	}, 30_000);
});
