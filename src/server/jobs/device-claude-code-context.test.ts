import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runClaudeCodeOnComputer } from "./device-claude-code";

/**
 * The composer's context ring: a local Claude Code turn keeps how full the
 * window is (the CLI's usage on its last assistant message) on the turn's user
 * message, as the cloud runner does, so the ring has a reading to show.
 */
const paths: string[] = [];
afterEach(() => {
	for (const entry of paths.splice(0))
		fs.rmSync(entry, { recursive: true, force: true });
});

function repository() {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cc-ctx-"));
	paths.push(folder);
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
const line = (value) => console.log(JSON.stringify(value));
line({ type: 'system', subtype: 'init', session_id: '11111111-1111-4111-8111-111111111111' });
line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 5, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200, output_tokens: 20 } } });
line({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: '11111111-1111-4111-8111-111111111111' });
`;

describe("a local Claude Code turn's context reading", () => {
	it("is kept on the turn's user message for the composer's ring", async () => {
		const folder = repository();
		const bin = path.join(folder, "..", `fake-claude-${path.basename(folder)}`);
		fs.writeFileSync(bin, FAKE_CLAUDE, { mode: 0o755 });
		paths.push(bin);
		const home = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cc-home-"));
		paths.push(home);
		const finalized: unknown[][] = [];
		const session = {
			turn: {
				id: "turn-1",
				session_id: "22222222-2222-4222-8222-222222222222",
				model_id: "sonnet",
			},
			history: async () => ({
				items: [{ kind: "userMessage", id: "u1", text: "hi" }],
				messages: [{ role: "user", content: "hi" }],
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
		const [, items] = finalized[0] as [
			string,
			{
				kind: string;
				contextUsage?: { context?: { last: { totalTokens: number } } };
			}[],
		];
		const user = items.find((item) => item.kind === "userMessage");
		expect(user?.contextUsage?.context?.last.totalTokens).toBe(1225);
	}, 30_000);
});
