import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { runClaudeCodeOnComputer } from "./device-claude-code";

/**
 * A Claude Code chat on this computer works on files as the cloud's does: Bash,
 * and view_image for pictures. The person's own rules about the file tools keep
 * them on. YTIMESY_REAL_CLAUDE=1 also runs the real CLI on this computer's login.
 */
const folders: string[] = [];
afterEach(() => {
	for (const folder of folders.splice(0))
		fs.rmSync(folder, { recursive: true, force: true });
});
const temp = () => {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cc-files-"));
	folders.push(folder);
	return folder;
};
// 64x64, one solid red.
const RED = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAT0lEQVR42u3PQQkAAAgEsItw/dMZxQi+hcEKLNO+FgEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQGBywLQTQDx3uY1cQAAAABJRU5ErkJggg==",
	"base64",
);

const FAKE = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const after = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : ''; };
(async () => {
  const server = JSON.parse(fs.readFileSync(after('--mcp-config'), 'utf8')).mcpServers.ytimesy;
  const call = (method, params) => fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json', ...server.headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).then(r => r.json());
  const seen = await call('tools/call', { name: 'view_image', arguments: { path: 'red.png' } });
  const told = { off: after('--disallowedTools').split(','), named: after('--append-system-prompt').includes('"view_image"'), content: seen.result.content.map(c => c.type) };
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(told), session_id: '11111111-1111-4111-8111-111111111111' }));
})();
`;

async function turn(input: { bin: string; home: string; text: string }) {
	const folder = temp();
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: folder, stdio: "ignore" });
	git("init", "-q", "-b", "main");
	git("config", "user.email", "t@example.com");
	git("config", "user.name", "t");
	fs.writeFileSync(path.join(folder, "red.png"), RED);
	git("add", ".");
	git("commit", "-q", "-m", "init");
	const finalized: unknown[][] = [];
	const session = {
		turn: {
			id: "turn-1",
			session_id: "22222222-2222-4222-8222-222222222222",
			model_id: "claude-opus-5-6",
		},
		history: async () => ({
			items: [],
			messages: [{ role: "user", content: input.text }],
		}),
		port: async () => ({ folder }),
		renew: async () => "ok",
		wasStopped: () => false,
		publishProgress: () => undefined,
		finalize: async (...args: unknown[]) => {
			finalized.push(args);
			return "completed";
		},
	};
	await runClaudeCodeOnComputer(
		session as never,
		{
			bin: input.bin,
			env: {
				...process.env,
				HOME: input.home,
				YTIMESY_STATE_DIR: path.join(temp(), "state"),
			},
			allowed: () => true,
			pollMs: 50,
		} as never,
	);
	const messages = finalized[0]?.[2] as { content: unknown }[];
	return { answer: String(messages?.at(-1)?.content), finalized };
}

const fake = () => {
	const bin = path.join(temp(), "claude");
	fs.writeFileSync(bin, FAKE, { mode: 0o755 });
	return bin;
};

it("offers Bash and view_image, and switches the file tools off", async () => {
	const { answer } = await turn({ bin: fake(), home: temp(), text: "hi" });
	const told = JSON.parse(answer);
	expect(told.off).toEqual(
		expect.arrayContaining(["Read", "Write", "Edit", "Glob", "Grep"]),
	);
	expect(told.off).not.toContain("Bash");
	expect(told.named).toBe(true);
	expect(told.content).toEqual(["text", "image"]);
});

it("keeps the file tools when the person has a hook on them", async () => {
	const home = temp();
	fs.mkdirSync(path.join(home, ".claude"));
	fs.writeFileSync(
		path.join(home, ".claude/settings.json"),
		JSON.stringify({ hooks: { PostToolUse: [{ matcher: "Edit|Write" }] } }),
	);
	const { answer } = await turn({ bin: fake(), home, text: "hi" });
	const told = JSON.parse(answer);
	expect(told.off).not.toContain("Edit");
	expect(told.off).not.toContain("Read");
	expect(told.named).toBe(false);
});

it.runIf(process.env.YTIMESY_REAL_CLAUDE === "1")(
	"the real CLI sees a picture through view_image and writes with Bash",
	async () => {
		const { answer, finalized } = await turn({
			bin: "claude",
			home: os.homedir(),
			text: "Look at red.png and write its color, one lowercase word, to color.txt. Then reply with the color only.",
		});
		expect(answer.toLowerCase()).toContain("red");
		const items = JSON.stringify(finalized[0]?.[1]);
		expect(items).toContain("view_image");
		expect(items).toContain("color.txt");
	},
	120_000,
);
