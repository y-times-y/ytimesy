import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runClaudeCodeOnComputer } from "./device-claude-code";
import type { DeviceCustomize, DeviceExtraTool } from "./device-turn-ports";

/**
 * Claude Code on this computer sees its own changes to ytimesy: `look` is an
 * MCP tool whose result is an image, a write through app_customize carries
 * the self-check's findings, and `inspect` answers what the page has, and
 * finishing is never refused: the app's end-of-turn step runs after the CLI
 * exits. A fake `claude` does what the real one does: reads --mcp-config and
 * calls the tools.
 */
const folders: string[] = [];
afterEach(() => {
	for (const folder of folders.splice(0))
		fs.rmSync(folder, { recursive: true, force: true });
});

function repository() {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cc-look-"));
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
  const log = [];
  const written = await call('tools/call', { name: 'app_customize', arguments: { action: 'write', path: 'styles/a.css', content: 'x' } });
  log.push('write: ' + written.result.content[0].text.replace(/\\n/g, ' | '));
  const inspected = await call('tools/call', { name: 'inspect', arguments: { point: { x: 40, y: 300 } } });
  log.push('inspect: ' + inspected.result.content[0].text);
  const looked = await call('tools/call', { name: 'look', arguments: { screens: ['sidebar'] } });
  log.push('look: ' + looked.result.content.map(c => c.type === 'image' ? 'image ' + c.mimeType + ' ' + c.data : c.text).join(' / '));
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: log.join(' ## '), session_id: '11111111-1111-4111-8111-111111111111' }));
})();
`;

function fakeSession(folder: string) {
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
				messages: [{ role: "user", content: "make the sidebar teal" }],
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

describe("Claude Code's turn that changes ytimesy", () => {
	it("gets look as an image, inspect as text, the self-check with the write, and is never kept from finishing", async () => {
		const folder = repository();
		const bin = path.join(folder, "..", `fake-claude-${path.basename(folder)}`);
		fs.writeFileSync(bin, FAKE_CLAUDE, { mode: 0o755 });
		folders.push(bin);
		const home = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cc-home-"));
		folders.push(home);
		const events: string[] = [];
		const customize: DeviceCustomize = {
			owns: () => false,
			start: async () => {
				events.push("start");
			},
			afterTool: async (_turn, tool) => {
				events.push(`afterTool:${tool}`);
				return "Self-check failed: white text on white.";
			},
			beforeFinish: async () => {
				events.push("beforeFinish");
				return null;
			},
			inspect: async (request) => {
				events.push(`inspect:${JSON.stringify(request)}`);
				return "Elements at (40, 300): 1. aside OPAQUE LAYER";
			},
			look: async (screens) => {
				events.push(`look:${screens.join(",")}`);
				return {
					text: "Sidebar shown.",
					images: [{ label: "sidebar", base64: "SU1BR0U=" }],
				};
			},
		};
		const extraTools = async (): Promise<readonly DeviceExtraTool[]> => [
			{
				name: "app_customize",
				description: "Change the app",
				inputSchema: { type: "object", properties: {} },
				builtIn: true,
				call: async () => "Wrote styles/a.css.",
			},
		];
		const fake = fakeSession(folder);
		const outcome = await runClaudeCodeOnComputer(fake.value, {
			allowed: () => true,
			bin,
			pollMs: 50,
			extraTools,
			customize,
			env: {
				...process.env,
				HOME: home,
				YTIMESY_STATE_DIR: path.join(home, "state"),
			},
		});
		expect(outcome).toBe("completed");
		const result = JSON.stringify(fake.finalized[0]);
		// The write carries the self-check's finding.
		expect(result).toContain("Self-check failed: white text on white.");
		// look returned an image (the bytes reached the CLI side) and its text.
		expect(result).toContain(
			"Sidebar shown. / sidebar / image image/jpeg SU1BR0U=",
		);
		// inspect returned the page's answer as text.
		expect(result).toContain(
			"inspect: Elements at (40, 300): 1. aside OPAQUE LAYER",
		);
		// The chat's item for the call does not keep the picture's bytes.
		expect(result).not.toContain('\\"base64\\"');
		expect(events).toEqual([
			"start",
			"afterTool:app_customize",
			'inspect:{"point":{"x":40,"y":300}}',
			"look:sidebar",
			// The turn ended without a look being asked for, and the CLI was never held back.
			"beforeFinish",
		]);
	}, 30_000);

	it("works in the app's own folder itself (the mods folder), not in a worktree copy", async () => {
		const folder = repository();
		const bin = path.join(folder, "..", `fake-claude-${path.basename(folder)}`);
		fs.writeFileSync(
			bin,
			`#!/usr/bin/env node
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'cwd ' + require('node:fs').realpathSync(process.cwd()), session_id: '11111111-1111-4111-8111-111111111111' }));
`,
			{ mode: 0o755 },
		);
		folders.push(bin);
		const home = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cc-home-"));
		folders.push(home);
		const run = async (inPlace: boolean) => {
			const fake = fakeSession(folder);
			await runClaudeCodeOnComputer(fake.value, {
				allowed: () => true,
				bin,
				pollMs: 50,
				...(inPlace ? { worksInPlace: () => true } : {}),
				env: {
					...process.env,
					HOME: home,
					YTIMESY_STATE_DIR: path.join(home, "state"),
				},
			});
			return JSON.stringify(fake.finalized[0]);
		};
		expect(await run(true)).toContain(`cwd ${fs.realpathSync(folder)}"`);
		expect(await run(false)).not.toContain(`cwd ${fs.realpathSync(folder)}"`);
	}, 30_000);

	it("offers no look and no Stop hook where the app has no checks", async () => {
		const folder = repository();
		const bin = path.join(folder, "..", `fake-claude-${path.basename(folder)}`);
		fs.writeFileSync(
			bin,
			`#!/usr/bin/env node
const args = process.argv.slice(2);
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'settings ' + args.includes('--settings'), session_id: '11111111-1111-4111-8111-111111111111' }));
`,
			{ mode: 0o755 },
		);
		folders.push(bin);
		const home = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cc-home-"));
		folders.push(home);
		const fake = fakeSession(folder);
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
		expect(JSON.stringify(fake.finalized[0])).toContain("settings false");
	}, 30_000);
});
