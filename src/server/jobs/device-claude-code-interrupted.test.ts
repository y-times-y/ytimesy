import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SessionItem } from "#/domain/session-item";
import { runClaudeCodeOnComputer } from "./device-claude-code";

/**
 * Claude Code ended by itself in the middle of a command ("Claude Code stopped
 * (exit 0)."): an interrupt from outside makes the real one (2.1.357) answer
 * the call with an error, print a result without words, and exit 0. The turn
 * goes on in the same Claude session once; a second time it says so.
 */
const folders: string[] = [];
afterEach(() => {
	for (const folder of folders.splice(0))
		fs.rmSync(folder, { recursive: true, force: true });
});
function temp(prefix: string) {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	folders.push(folder);
	return folder;
}

const SESSION = "11111111-1111-4111-8111-111111111111";
const FAKE = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('2.1.357 (Claude Code)'); process.exit(0); }
const out = (value) => process.stdout.write(JSON.stringify({ session_id: '${SESSION}', ...value }) + '\\n');
let prompt = '';
process.stdin.on('data', (chunk) => { prompt += chunk; });
process.stdin.on('end', () => {
  const run = fs.existsSync(process.env.FAKE_LOG) ? fs.readFileSync(process.env.FAKE_LOG, 'utf8').trim().split('\\n').length : 0;
  fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args, prompt }) + '\\n');
  out({ type: 'system', subtype: 'init' });
  if (process.env.FAKE_LIMIT) {
    const text = "You've hit your limit \\u00b7 resets 3pm (America/Los_Angeles)";
    out({ type: 'assistant', message: { id: 'a', role: 'assistant', content: [{ type: 'text', text: 'Reading it first.' }] } });
    out({ type: 'assistant', error: 'rate_limit', message: { id: 'b', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }] } });
    out({ type: 'result', subtype: 'success', is_error: true, num_turns: 1, result: text });
    process.exit(1);
  }
  if (run >= Number(process.env.FAKE_CUTS)) {
    out({ type: 'assistant', message: { id: 'm' + run, role: 'assistant', content: [{ type: 'text', text: 'Both pictures are there.' }] } });
    out({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: 'Both pictures are there.', usage: { input_tokens: 5, output_tokens: 7, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } });
    return;
  }
  out({ type: 'assistant', message: { id: 'm' + run, role: 'assistant', content: [{ type: 'text', text: 'Taking picture ' + run }] } });
  out({ type: 'assistant', message: { id: 'm' + run, role: 'assistant', content: [{ type: 'tool_use', id: 'call-' + run, name: 'Bash', input: { command: 'node shoot.mjs' } }] } });
  if (process.env.FAKE_HANG) { setInterval(() => {}, 1000); process.on('SIGTERM', () => { end(); process.exit(0); }); return; }
  end();
  function end() {
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call-' + run, is_error: true, content: "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file)." }] } });
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 2, errors: ['[ede_diagnostic]'], usage: { input_tokens: 3, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } });
  }
});
`;

async function turn(more: {
	cuts: number;
	hang?: boolean;
	stop?: boolean;
	/** The plan is used up; whether another one takes the turn over. */
	limit?: boolean;
	/** What the chat already shows. */
	items?: unknown[];
	onSpent?: (stopped: {
		items: readonly SessionItem[];
		messages: readonly unknown[];
	}) => void;
}) {
	const folder = temp("ytimesy-cc-cut-");
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: folder, stdio: "ignore" });
	git("init", "-q", "-b", "main");
	git("config", "user.email", "t@example.com");
	git("config", "user.name", "t");
	fs.writeFileSync(path.join(folder, "README.md"), "x");
	git("add", ".");
	git("commit", "-q", "-m", "init");
	const home = temp("ytimesy-cc-home-");
	const bin = path.join(home, "claude");
	fs.writeFileSync(bin, FAKE, { mode: 0o755 });
	const log = path.join(home, "log");
	const finalized: {
		state: string;
		items: SessionItem[];
		messages: unknown;
	}[] = [];
	const outcome = await runClaudeCodeOnComputer(
		{
			turn: {
				id: "turn-1",
				session_id: "22222222-2222-4222-8222-222222222222",
				model_id: "claude-haiku-5-5",
			},
			history: async () => ({
				items: more.items ?? [],
				messages: [{ role: "user", content: "Take two pictures" }],
			}),
			port: async () => ({ folder }),
			renew: async () => (more.stop && fs.existsSync(log) ? "cancel" : "ok"),
			publishProgress: () => undefined,
			wasStopped: () => false,
			planSpent: async (stopped: never) => {
				more.onSpent?.(stopped);
				return Boolean(more.onSpent);
			},
			finalize: async (
				state: string,
				items: SessionItem[],
				messages: unknown,
			) => {
				finalized.push({ state, items, messages });
				return state;
			},
		} as never,
		{
			allowed: () => true,
			detectVersion: async () => null,
			bin,
			pollMs: 50,
			env: {
				...process.env,
				HOME: home,
				YTIMESY_STATE_DIR: path.join(home, "state"),
				FAKE_LOG: log,
				FAKE_CUTS: String(more.cuts),
				...(more.hang ? { FAKE_HANG: "1" } : {}),
				...(more.limit ? { FAKE_LIMIT: "1" } : {}),
			},
		},
	);
	const runs = fs
		.readFileSync(log, "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line) as { args: string[]; prompt: string });
	return { outcome, runs, finalized };
}

describe("Claude Code interrupted from outside", () => {
	it("goes on in the same session, checks first, and keeps what was shown", async () => {
		const { outcome, runs, finalized } = await turn({ cuts: 1 });
		expect(outcome).toBe("completed");
		expect(finalized).toHaveLength(1);
		expect(runs).toHaveLength(2);
		expect(runs[1]?.args.join(" ")).toContain(`--resume ${SESSION}`);
		expect(runs[1]?.prompt).toContain("already did");
		expect(runs[1]?.prompt).not.toContain("Take two pictures");
		const items = finalized[0]?.items ?? [];
		const said = JSON.stringify(items);
		expect(said).toContain("Taking picture 0");
		expect(said).toContain("Both pictures are there.");
		expect(said).toContain("Claude Code was interrupted and picked up again.");
		// Nobody refused the command.
		expect(said).not.toContain("doesn't want to proceed");
		expect(items.some((item) => item.kind === "error")).toBe(false);
		expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
	}, 30_000);

	it("says so in plain words, with a way on, when it happens again", async () => {
		const { outcome, runs, finalized } = await turn({ cuts: 9 });
		expect(outcome).toBe("failed");
		expect(runs).toHaveLength(2);
		expect(finalized).toHaveLength(1);
		expect(finalized[0]?.items.at(-1)).toMatchObject({
			kind: "error",
			message: "Claude Code was interrupted.",
			needs: "continue",
		});
		const said = JSON.stringify(finalized[0]?.items);
		expect(said).toContain("Taking picture 1");
		expect(said).not.toContain("picked up again");
	}, 30_000);

	it("never goes on after a Stop", async () => {
		const { outcome, runs } = await turn({ cuts: 9, hang: true, stop: true });
		expect(outcome).toBe("cancelled");
		expect(runs).toHaveLength(1);
	}, 30_000);
});

describe("Claude Code on a plan that is used up", () => {
	it("hands the turn over with what was done, and settles nothing", async () => {
		const spent: string[] = [];
		const { finalized } = await turn({
			cuts: 0,
			limit: true,
			onSpent: (stopped) => spent.push(JSON.stringify(stopped)),
		});
		expect(finalized).toHaveLength(0);
		expect(spent).toHaveLength(1);
		expect(spent[0]).toContain("Take two pictures");
		expect(spent[0]).toContain("Reading it first.");
		expect(spent[0]).not.toContain("hit your limit");
	}, 30_000);

	it("says the plan's own words when nothing else can take it", async () => {
		const { outcome, finalized } = await turn({ cuts: 0, limit: true });
		expect(outcome).toBe("failed");
		expect(JSON.stringify(finalized[0]?.items)).toContain("hit your limit");
	}, 30_000);
});

describe("the tokens of a Claude Code turn that did not start here", () => {
	const spent = {
		inputTokens: 100,
		outputTokens: 10,
		uncachedInputTokens: 100,
		cacheReadTokens: 0,
		cacheWriteTokens: 0,
	};
	const asked = { kind: "userMessage", id: "u", text: "Take two pictures" };
	const used = (items: readonly SessionItem[] | undefined) =>
		items?.find((item) => item.kind === "userMessage")?.apiUsage;

	it("adds to what the other plan's model had used", async () => {
		const { finalized } = await turn({
			cuts: 0,
			items: [
				{ ...asked, apiUsage: spent },
				{
					kind: "modelSwitch",
					id: "turn-1:switch-1",
					state: "switched",
					usageBefore: spent,
				},
			],
		});
		expect(used(finalized[0]?.items)).toMatchObject({
			inputTokens: 105,
			outputTokens: 17,
		});
	}, 30_000);

	it("counts both runs of a turn that was interrupted", async () => {
		const { finalized } = await turn({ cuts: 1, items: [asked] });
		expect(used(finalized[0]?.items)).toMatchObject({
			inputTokens: 8,
			outputTokens: 9,
		});
	}, 30_000);

	it("does not count a turn twice when its run is read again from the start", async () => {
		const { finalized } = await turn({
			cuts: 0,
			items: [{ ...asked, apiUsage: spent }],
		});
		expect(used(finalized[0]?.items)).toMatchObject({ inputTokens: 5 });
	}, 30_000);
});
