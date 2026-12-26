import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { WAKE_COMMAND_ALLOWED } from "#/domain/chat-wake";
import type { SessionItem } from "#/domain/session-item";
import { runClaudeCodeOnComputer } from "./device-claude-code";

const folders: string[] = [];
afterEach(() => {
	for (const folder of folders.splice(0))
		fs.rmSync(folder, { recursive: true, force: true });
});

function repository() {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cc-wakes-"));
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
  const names = (await call('tools/list', {})).result.tools.map(t => t.name);
  const said = [];
  if (names.includes('wake_me')) for (const input of [
    { action: 'create', reason: 'the build', time: { inMinutes: 5 } },
    { action: 'create', reason: 'the tests', command: { command: 'echo done' } },
  ]) said.push((await call('tools/call', { name: 'wake_me', arguments: input })).result.content[0].text);
  const result = JSON.stringify({ offered: names.includes('wake_me'), said, named: after('--append-system-prompt').includes('wake_me'), off: after('--disallowedTools').includes('CronCreate') });
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result, session_id: '11111111-1111-4111-8111-111111111111' }));
})();
`;

/** One turn of a fake `claude` that calls wake_me as the real CLI would. */
async function turn(input: {
	parent: string | null;
	localWakes: boolean;
	/** A helper this app keeps, with this role. */
	role?: string;
}) {
	const folder = repository();
	const bin = path.join(folder, "..", `fake-claude-${path.basename(folder)}`);
	fs.writeFileSync(bin, FAKE_CLAUDE, { mode: 0o755 });
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cc-home-"));
	folders.push(bin, home);
	const finalized: unknown[][] = [];
	const answer = (asked: { reason?: string; command?: unknown }) =>
		asked.command ? WAKE_COMMAND_ALLOWED : `Kept: ${asked.reason}`;
	const waitsFor = () => ["the build", "the tests"];
	const session: Record<string, unknown> = {
		turn: { id: randomUUID(), session_id: randomUUID(), model_id: "sonnet" },
		history: async () => ({
			items: [],
			messages: [{ role: "user", content: "watch the tests" }],
		}),
		localWakes: input.localWakes
			? { answer, waiting: () => 0, waitsFor }
			: null,
		hasLocalHelpers: () => input.role !== undefined,
		contentStaysHereNow: () => input.role !== undefined,
		port: async (op: string, args: { input: { reason?: string } }) =>
			op === "wakes"
				? answer(args.input)
				: op === "sessionMetadata"
					? { parentSessionId: input.parent, agentRole: input.role ?? null }
					: { folder },
		renew: async () => "ok",
		publishProgress: () => undefined,
		finalize: async (...args: unknown[]) => {
			finalized.push(args);
			return "completed";
		},
	};
	const outcome = await runClaudeCodeOnComputer(session as never, {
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
		SessionItem[],
		{ content: string }[],
	];
	return {
		items,
		session,
		reply: JSON.parse(String(messages.at(-1)?.content)),
	};
}

it("gives a Claude Code chat on a computer wake_me in place of its own timers", async () => {
	const { items, reply } = await turn({ parent: null, localWakes: true });
	expect(reply).toMatchObject({ offered: true, named: true, off: true });
	expect(reply.said[0]).toContain("Kept: the build");
	// The command is the chat's own background command: its exit wakes the chat.
	const command = items.find(
		(item) => item.kind === "dynamicToolCall" && item.background?.wake,
	);
	expect(command).toMatchObject({ background: { label: "the tests" } });
}, 30_000);

it("gives it to a read-only helper, which then waits in place of reporting", async () => {
	const { session, reply } = await turn({
		parent: "a-parent",
		localWakes: true,
		role: "researcher",
	});
	expect(reply).toMatchObject({ offered: true, named: true });
	expect(session.waitingFor).toBe("Waiting for the build and the tests");
	expect(session.reportAtFinalize).toBeUndefined();
}, 30_000);

it("offers it to no checker, and not where nothing would keep the wake", async () => {
	for (const input of [
		{ parent: "a-parent", localWakes: true, role: "checker" },
		{ parent: "a-parent", localWakes: true },
		{ parent: null, localWakes: false },
	])
		expect((await turn(input)).reply).toMatchObject({
			offered: false,
			named: false,
		});
}, 60_000);
