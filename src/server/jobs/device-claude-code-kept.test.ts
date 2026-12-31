import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { liveStepLabel, liveStepOf } from "#/domain/live-step";
import type { SessionItem } from "#/domain/session-item";
import {
	forgetClaudeSession,
	runClaudeCodeOnComputer,
	startClaudeAhead,
	stop,
} from "./device-claude-code";
import { localChatMemoryCore } from "./device-memory";
import { removeLeftWorktrees } from "./device-workspace";
import {
	type ClaudePids,
	createLocalClaudeBackground,
} from "./local-claude-background";
import { createKeptClaudes } from "./local-claude-kept";

/**
 * A Claude Code CLI kept between a chat's messages, or started while the person
 * types. The stand-in speaks the real one's lines (measured on 2.1.357): it
 * answers `mcp_status` while it connects, repeats a message as it reads it,
 * counts tokens per message, and answers until its input ends.
 */
const CHAT = "22222222-2222-4222-8222-222222222222";
const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('2.1.357 (Claude Code)'); process.exit(0); }
const log = (value) => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ pid: process.pid, ...value }) + '\\n');
const at = (flag) => args[args.indexOf(flag) + 1];
log({ start: args, timeout: process.env.MCP_TIMEOUT });
const out = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
const session = args.includes('--resume') ? at('--resume') : '11111111-1111-4111-8111-' + String(process.pid).padStart(12, '0');
const mcp = Object.values(JSON.parse(fs.readFileSync(at('--mcp-config'), 'utf8')).mcpServers)[0];
const rpc = (method, params) => fetch(mcp.url, { method: 'POST', headers: { ...mcp.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: Math.random(), method, params }) }).then((r) => r.json());
const connectMs = Number(process.env.FAKE_CONNECT_MS || 0);
let connected = !connectMs;
let failed = Boolean(process.env.FAKE_DEAD);
const inbox = [];
let busy = false;
const result = (text, more = {}) => out({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: text, session_id: session, usage: { input_tokens: 100, output_tokens: 7 }, ...more });
const say = (text) => { out({ type: 'assistant', session_id: session, message: { role: 'assistant', content: [{ type: 'text', text }] } }); result(text); };
const serve = async (event) => {
  const text = event.message.content[0].text;
  log({ text });
  if (text === '/compact') {
    out({ type: 'system', subtype: 'init', session_id: session });
    out({ type: 'system', subtype: 'status', status: null, compact_result: 'success', session_id: session });
    out({ type: 'system', subtype: 'compact_boundary', session_id: session, compact_metadata: { trigger: 'manual', pre_tokens: 20085, post_tokens: 4262 } });
    out({ ...event, isReplay: true });
    return result('', { num_turns: 0, usage: { input_tokens: 0, output_tokens: 0 } });
  }
  out({ type: 'system', subtype: 'init', session_id: session });
  out({ ...event, isReplay: true });
  if (text.includes('die now')) process.exit(1);
  if (text.includes('interrupt me')) { out({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 1, session_id: session }); return process.exit(0); }
  if (text.includes('fail')) return out({ type: 'result', subtype: 'success', is_error: true, result: 'API Error: 500 no', session_id: session });
  if (text.includes('hold on')) return new Promise(() => {});
  if (text.includes('leave a command')) {
    out({ type: 'system', subtype: 'task_started', task_id: 'dev', tool_use_id: 't', description: 'dev', is_backgrounded: true });
  }
  if (text.includes('use the tool')) {
    const answer = await rpc('tools/call', { name: 'search_memory', arguments: { query: 'x' } });
    log({ tool: JSON.stringify(answer).slice(0, 200) });
  }
  if (text.includes('speak live')) {
    out({ type: 'system', subtype: 'status', status: 'requesting', session_id: session });
    await new Promise((r) => setTimeout(r, 60));
    log({ spoke: Date.now() });
    out({ type: 'stream_event', event: { type: 'message_start', message: { id: 'm1' } } });
    out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'live' } } });
    await new Promise((r) => setTimeout(r, 600));
  }
  const said = 'answer to: ' + text.split('\\n').pop();
  say(said);
  if (args.includes('--prompt-suggestions')) setTimeout(() => out({ type: 'prompt_suggestion', suggestion: 'after ' + said, session_id: session }), 150);
  if (text.includes('then work alone')) setTimeout(() => out({ type: 'system', subtype: 'init', session_id: session }), 700);
  if (text.includes('then die')) setTimeout(() => process.exit(1), 700);
  if (text.includes('then go deaf')) deaf = true;
};
let deaf = false;
const pump = async () => {
  if (busy || !connected) return;
  busy = true;
  while (inbox.length) await serve(inbox.shift());
  busy = false;
};
void rpc('tools/list').then((r) => log({ tools: r.result.tools.length }));
setTimeout(() => { connected = true; void pump(); }, connectMs);
let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  for (let end; (end = buffer.indexOf('\\n')) >= 0; ) {
    const event = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (deaf) { log({ deaf: event.type }); continue; }
    if (event.type !== 'control_request') { inbox.push(event); void pump(); continue; }
    const { subtype, serverName } = event.request;
    if (subtype === 'mcp_reconnect') { log({ reconnect: serverName }); failed = false; }
    const response = subtype === 'mcp_status'
      ? { mcpServers: [{ name: 'ytimesy', status: 'connected', config: { headers: { Authorization: 'secret' } } }, { name: 'PostHog', status: connected ? (failed ? 'failed' : 'connected') : 'pending' }] }
      : subtype === 'get_context_usage' ? { totalTokens: 21000, maxTokens: 400000, isAutoCompactEnabled: true, messageBreakdown: { userMessageTokens: 200 } } : undefined;
    setTimeout(() => out({ type: 'control_response', response: { subtype: 'success', request_id: event.request_id, ...(response ? { response } : {}) } }), subtype === 'get_context_usage' ? 450 : 0);
  }
});
process.stdin.on('end', () => process.exit(0));
`;

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
async function until(what: string, check: () => boolean) {
	const end = Date.now() + 10_000;
	while (!check()) {
		if (Date.now() > end) throw new Error(`Never: ${what}`);
		await delay(20);
	}
}

type Line = {
	pid: number;
	start?: string[];
	spoke?: number;
	text?: string;
	tool?: string;
	reconnect?: string;
	timeout?: string;
	deaf?: string;
};
type Extra = {
	chat?: string;
	model?: string;
	settings?: Record<string, unknown>;
	helper?: boolean;
	renew?: () => string;
	finalize?: string;
	progress?: (items: readonly SessionItem[]) => void;
	env?: Record<string, string>;
	allowDefaultPush?: boolean;
	suggestion?: (text: string) => void;
	planSpent?: () => Promise<boolean>;
	port?: (op: string) => unknown;
};

function computer(
	options: {
		idleMs?: number;
		lowMemory?: () => Promise<boolean>;
		gone?: (chatId: string) => boolean;
		reviveMs?: number;
		newIdleMs?: number;
		env?: Record<string, string>;
	} = {},
) {
	const root = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cc-kept-")),
	);
	cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
	const file = (...names: string[]) => path.join(root, ...names);
	const folder = file("repo");
	fs.mkdirSync(folder);
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: folder, stdio: "ignore" });
	git("init", "-q", "-b", "main");
	git("config", "user.email", "t@example.com");
	git("config", "user.name", "t");
	fs.writeFileSync(path.join(folder, "README.md"), "x");
	git("add", ".");
	git("commit", "-q", "-m", "init");
	fs.writeFileSync(file("claude"), FAKE_CLAUDE, { mode: 0o755 });
	fs.mkdirSync(file(".claude"));
	let pids: ClaudePids = { parked: [], running: [] };
	const background = createLocalClaudeBackground({
		end: stop,
		stateFile: file("background.json"),
		onPids: (next) => {
			pids = next;
		},
	});
	const kept = createKeptClaudes({
		background,
		end: stop,
		sweepMs: 40,
		...options,
	});
	cleanups.push(() => {
		kept.endAll();
		background.stopAll();
		for (const { pid, start } of log())
			if (start && alive(pid)) process.kill(pid, "SIGKILL");
	});
	const log = (): Line[] =>
		fs.existsSync(file("log"))
			? fs
					.readFileSync(file("log"), "utf8")
					.trim()
					.split("\n")
					.map((line) => JSON.parse(line))
			: [];
	const env = (more: Record<string, string> = {}) => ({
		...process.env,
		CLAUDE_CONFIG_DIR: undefined,
		MCP_TIMEOUT: undefined,
		HOME: root,
		YTIMESY_STATE_DIR: file("state"),
		FAKE_LOG: file("log"),
		...options.env,
		...more,
	});
	let turns = 0;
	const run = async (text: string, extra: Extra = {}) => {
		const id = `turn-${++turns}`;
		let items: SessionItem[] = [];
		const outcome = await runClaudeCodeOnComputer(
			{
				turn: {
					id,
					session_id: extra.chat ?? CHAT,
					model_id: extra.model ?? "sonnet",
					settings: extra.settings,
				},
				history: async () => ({
					items: [{ kind: "userMessage", id: `u-${id}`, text }],
					messages: [{ role: "user", content: text }],
				}),
				port: async (op: string) => extra.port?.(op) ?? { folder },
				renew: async () => extra.renew?.() ?? "ok",
				wasStopped: () => extra.renew?.() === "cancel",
				publishProgress: extra.progress ?? (() => undefined),
				queuedSends: null,
				planSpent: extra.planSpent,
				tapSuggestion: (tapped: { text: string }) =>
					extra.suggestion?.(tapped.text),
				finalize: async (state: string, next: SessionItem[]) => {
					items = next;
					return extra.finalize ?? state;
				},
			} as never,
			{
				allowed: () => true,
				bin: file("claude"),
				pollMs: 50,
				keptUnreadMs: 400,
				memoryDir: file("memory"),
				allowDefaultPush: () => extra.allowDefaultPush === true,
				reach: { probe: async () => true },
				...(extra.helper ? {} : { background, kept }),
				env: env(extra.env),
			},
		);
		return { outcome, items };
	};
	/** The person types in a thread that has sent nothing yet. */
	const fresh = (
		chat: string,
		picked: { model: string; reasoning?: string } = { model: "sonnet" },
	) =>
		startClaudeAhead(chat, picked, {
			allowed: () => true,
			bin: file("claude"),
			background,
			kept,
			env: env(),
			newIn: folder,
		});
	const worktree = (chat: string) =>
		file(".ytimesy-worktrees", `repo-${chat.slice(0, 8)}`);
	const branches = () =>
		execFileSync("git", ["branch", "--format=%(refname:short)"], {
			cwd: folder,
			encoding: "utf8",
		})
			.trim()
			.split("\n");
	return {
		run,
		fresh,
		git,
		worktree,
		branches,
		kept,
		background,
		file,
		folder,
		env,
		log,
		pids: () => pids,
		starts: () => log().filter((line) => line.start),
		texts: () => log().flatMap((line) => (line.text ? [line.text] : [])),
		ahead: (
			picked: { model: string; reasoning?: string } = { model: "sonnet" },
		) =>
			startClaudeAhead(CHAT, picked, {
				allowed: () => true,
				bin: file("claude"),
				background,
				kept,
				env: env(),
			}),
	};
}
const answered = (items: readonly SessionItem[]) =>
	items.flatMap((item) => (item.kind === "agentMessage" ? [item.text] : []));

describe("a Claude Code CLI kept for the chat's next message", () => {
	it("answers three messages with one process, each counted and shown as its own", async () => {
		const c = computer();
		for (const text of ["one", "two", "three"]) {
			const { outcome, items } = await c.run(text);
			expect(outcome).toBe("completed");
			expect(answered(items)).toEqual([`answer to: ${text}`]);
			// Its tokens are this message's, not the process's so far.
			expect(items.find((item) => item.kind === "userMessage")).toMatchObject({
				apiUsage: { outputTokens: 7 },
			});
			// Claude Code's own count of the context came in before the turn ended.
			expect(JSON.stringify(items)).toContain("21000");
			expect(c.pids().running).toEqual([]);
			expect(c.pids().parked).toHaveLength(1);
		}
		expect(c.starts()).toHaveLength(1);
		expect(c.texts()).toEqual(["one", "two", "three"]);
	}, 30_000);

	it("reaches the turn that runs now with its tool calls, and no turn between them", async () => {
		const c = computer();
		await c.run("one");
		const { items } = await c.run("use the tool");
		expect(c.starts()).toHaveLength(1);
		expect(c.log().find((line) => line.tool)?.tool).not.toContain(
			"This turn is over",
		);
		expect(JSON.stringify(items)).toContain("search_memory");
	}, 30_000);

	const changes: Record<string, (c: ReturnType<typeof computer>) => Extra> = {
		"the model": () => ({ model: "opus" }),
		"the effort": () => ({ settings: { reasoning: "high" } }),
		"the push permission": () => ({ allowDefaultPush: true }),
		"a variable (a key, another login)": () => ({
			env: { ANTHROPIC_API_KEY: "sk-other" },
		}),
		"whether the person's own settings load": () => ({
			env: { YTIMESY_CLAUDE_USER_SETTINGS: "0" },
		}),
		"next message suggestions": () => ({ settings: { suggest: true } }),
		"the tools it is offered": (c) => {
			fs.mkdirSync(c.file("memory"), { recursive: true });
			return { helper: false, env: {}, port: undefined, ...noMemory(c) };
		},
		"the person's settings file": (c) => {
			fs.writeFileSync(c.file(".claude", "settings.json"), '{"env":{}}');
			return {};
		},
		"the person's instructions": (c) => {
			fs.writeFileSync(c.file(".claude", "CLAUDE.md"), "Be brief.");
			return {};
		},
		"the person's tool servers": (c) => {
			fs.writeFileSync(
				c.file(".claude.json"),
				JSON.stringify({ mcpServers: { posthog: { url: "http://x" } } }),
			);
			return {};
		},
		"who is signed in": (c) => {
			fs.writeFileSync(
				c.file(".claude.json"),
				JSON.stringify({ oauthAccount: { accountUuid: "someone-else" } }),
			);
			return {};
		},
		"the CLI itself (an update)": (c) => {
			fs.writeFileSync(c.file("claude"), `${FAKE_CLAUDE}\n// newer`);
			return {};
		},
	};
	/** Memory switched off in the app: its tools and its instructions go. */
	const noMemory = (c: ReturnType<typeof computer>): Extra => {
		fs.writeFileSync(
			c.file("memory", ".settings.json"),
			JSON.stringify({ enabled: false }),
		);
		return {};
	};
	for (const [what, change] of Object.entries(changes))
		it(`starts afresh in the same conversation when this changed: ${what}`, async () => {
			const c = computer();
			await c.run("one");
			const [first] = c.starts() as [Line];
			const changed = change(c);
			const { outcome, items } = await c.run("two", changed);
			expect(outcome).toBe("completed");
			expect(answered(items)).toEqual(["answer to: two"]);
			expect(c.starts()).toHaveLength(2);
			expect(c.starts()[1]?.start).toContain("--resume");
			await until("the old one to end", () => !alive(first.pid));
			// And the new one is kept in its place.
			await c.run("three", changed);
			expect(c.starts()).toHaveLength(2);
		}, 30_000);

	it("does not take the counters Claude Code writes to its own file for a change", async () => {
		const c = computer();
		const write = (numStartups: number) =>
			fs.writeFileSync(
				c.file(".claude.json"),
				JSON.stringify({ numStartups, mcpServers: {} }),
			);
		write(1);
		await c.run("one");
		write(2);
		await c.run("two");
		expect(c.starts()).toHaveLength(1);
	}, 30_000);

	it("starts afresh when the chat works in another folder", async () => {
		const c = computer();
		await c.run("one");
		const other = c.file("other");
		execFileSync("git", ["clone", "-q", c.folder, other]);
		await c.run("two", { port: () => ({ folder: other }) });
		expect(c.starts()).toHaveLength(2);
	}, 30_000);

	it("starts afresh when another Claude Code wrote to the conversation", async () => {
		const c = computer();
		await c.run("one");
		const start = c.starts()[0] as Line;
		const session = `11111111-1111-4111-8111-${String(start.pid).padStart(12, "0")}`;
		const worktree = execFileSync("git", ["worktree", "list", "--porcelain"], {
			cwd: c.folder,
			encoding: "utf8",
		})
			.split("\n")
			.filter((line) => line.startsWith("worktree "))
			.at(-1)
			?.slice(9);
		const directory = c.file(
			".claude",
			"projects",
			String(worktree).replace(/[^a-zA-Z0-9]/g, "-"),
		);
		fs.mkdirSync(directory, { recursive: true });
		const record = path.join(directory, `${session}.jsonl`);
		fs.writeFileSync(record, "{}\n");
		const later = new Date(Date.now() + 60_000);
		fs.utimesSync(record, later, later);
		await c.run("two");
		expect(c.starts()).toHaveLength(2);
	}, 30_000);

	it("starts afresh from the chat's history after another plan or model took a turn", async () => {
		const c = computer();
		await c.run("one");
		forgetClaudeSession(c.env() as NodeJS.ProcessEnv, CHAT);
		await c.run("two");
		expect(c.starts()).toHaveLength(2);
		expect(c.starts()[1]?.start).not.toContain("--resume");
	}, 30_000);

	it("tells a kept one of notes that changed, once, and never inside a command", async () => {
		const c = computer();
		await c.run("one");
		const core = localChatMemoryCore({
			memoryDir: c.file("memory"),
			chatId: CHAT,
			project: null,
		});
		await core.remember({ text: "The person likes green", scope: "personal" });
		await c.run("/compact");
		await c.run("two");
		await c.run("three");
		expect(c.starts()).toHaveLength(1);
		const [, compact, two, three] = c.texts();
		expect(compact).toBe("/compact");
		expect(two).toMatch(/memory notes changed[\s\S]*green[\s\S]*two$/);
		expect(three).toBe("three");
	}, 30_000);

	it("goes on with one process through /compact", async () => {
		const c = computer();
		await c.run("one");
		const { outcome } = await c.run("/compact");
		expect(outcome).toBe("completed");
		await c.run("two");
		expect(c.starts()).toHaveLength(1);
	}, 30_000);

	it("gives a suggestion to the message it follows, not to the next one", async () => {
		const c = computer();
		const settings = { suggest: true };
		const first: string[] = [];
		const second: string[] = [];
		await c.run("one", { settings, suggestion: (text) => first.push(text) });
		await until("the suggestion", () => first.length === 1);
		// The second is sent on before its own suggestion is written.
		await c.run("two", { settings, suggestion: (text) => second.push(text) });
		await until("its suggestion", () => second.length === 1);
		expect(first).toEqual(["after answer to: one"]);
		expect(second).toEqual(["after answer to: two"]);
		expect(c.starts()).toHaveLength(1);
	}, 30_000);

	it("tries a tool server that did not answer again between messages", async () => {
		const c = computer({ env: { FAKE_DEAD: "1" }, reviveMs: 300 });
		await c.run("one");
		// Not at once: it would read no message meanwhile.
		await c.run("right after");
		expect(c.log().some((line) => line.reconnect)).toBe(false);
		await until("a new try", () =>
			c.log().some((line) => line.reconnect === "PostHog"),
		);
		await c.run("two");
		expect(c.starts()).toHaveLength(1);
	}, 30_000);
});

describe("what never leaves a CLI behind", () => {
	it("Stop, and the next message starts afresh", async () => {
		const c = computer();
		await c.run("one");
		let stopped = false;
		const turn = c.run("hold on", { renew: () => (stopped ? "cancel" : "ok") });
		await until("it to read the message", () => c.texts().length === 2);
		stopped = true;
		expect((await turn).outcome).toBe("cancelled");
		expect(c.kept.count()).toBe(0);
		await until("its end", () => !alive((c.starts()[0] as Line).pid));
		const { items } = await c.run("two");
		expect(answered(items)).toEqual(["answer to: two"]);
		expect(c.starts()).toHaveLength(2);
	}, 30_000);

	it("a Stop pressed before the message was written", async () => {
		const c = computer();
		await c.run("one");
		expect((await c.run("two", { renew: () => "cancel" })).outcome).toBe(
			"cancelled",
		);
		await until("its end", () => !alive((c.starts()[0] as Line).pid));
		expect(c.texts()).toEqual(["one"]);
	}, 30_000);

	it("a failed turn, an interrupted one, and one that died", async () => {
		const c = computer();
		await c.run("one");
		expect((await c.run("fail")).outcome).toBe("failed");
		expect(c.kept.count()).toBe(0);
		expect((await c.run("die now")).outcome).toBe("failed");
		expect(c.kept.count()).toBe(0);
		await c.run("interrupt me");
		expect((await c.run("two")).outcome).toBe("completed");
		expect(answered((await c.run("three")).items)).toEqual([
			"answer to: three",
		]);
	}, 40_000);

	it("a turn whose answer could not be saved", async () => {
		const c = computer();
		await c.run("one", { finalize: "cancelled" });
		await until("its end", () => !alive((c.starts()[0] as Line).pid));
	}, 30_000);

	it("a command left running keeps its own way: the next message goes to a copy", async () => {
		const c = computer();
		await c.run("one");
		await c.run("leave a command");
		expect(c.kept.count()).toBe(0);
		expect(c.background.running(CHAT)).toHaveLength(1);
		await c.run("two");
		expect(c.starts()).toHaveLength(2);
		expect(c.starts()[1]?.start).toContain("--fork-session");
	}, 30_000);

	it("a helper, whose report is its end", async () => {
		const c = computer();
		await c.run("one", { helper: true });
		await until("its end", () => !alive((c.starts()[0] as Line).pid));
		expect(c.kept.count()).toBe(0);
	}, 30_000);

	it("one that starts to work by itself, or dies while it waits", async () => {
		for (const text of ["then work alone", "then die"]) {
			const c = computer();
			await c.run(text);
			expect(c.kept.count()).toBe(1);
			await until("its end", () => c.kept.count() === 0);
			await until("its exit", () => !alive((c.starts()[0] as Line).pid));
			expect(answered((await c.run("two")).items)).toEqual(["answer to: two"]);
			expect(c.starts()).toHaveLength(2);
		}
	}, 30_000);

	it("one that does not read the message: the turn starts its own and answers once", async () => {
		const c = computer();
		await c.run("then go deaf");
		const { outcome, items } = await c.run("two");
		expect(outcome).toBe("completed");
		expect(answered(items)).toEqual(["answer to: two"]);
		expect(c.texts().filter((text) => text === "two")).toHaveLength(1);
		await until("its end", () => !alive((c.starts()[0] as Line).pid));
	}, 30_000);

	it("idle, low memory, a chat put away or moved, a third chat, the app's end", async () => {
		const idle = computer({ idleMs: 300 });
		await idle.run("one");
		await until("idle", () => idle.kept.count() === 0);

		let low = false;
		const memory = computer({ lowMemory: async () => low });
		await memory.run("one");
		await delay(100);
		expect(memory.kept.count()).toBe(1);
		low = true;
		await until("low memory", () => memory.kept.count() === 0);
		expect(await memory.ahead()).toBe(false);

		let gone = false;
		const moved = computer({ gone: () => gone });
		await moved.run("one");
		gone = true;
		await until("moved", () => moved.kept.count() === 0);

		const three = computer();
		const chat = (n: number) => `${n}2222222-2222-4222-8222-222222222222`;
		for (const n of [1, 2, 3]) await three.run("one", { chat: chat(n) });
		expect(three.kept.count()).toBe(2);
		await until("the oldest", () => !alive((three.starts()[0] as Line).pid));
		await three.run("two", { chat: chat(3) });
		expect(three.starts()).toHaveLength(3);
		// Noted for the next launch, which ends them if this app is killed.
		const noted = JSON.parse(
			fs.readFileSync(three.file("background.json"), "utf8"),
		) as { pid: number; app?: number }[];
		expect(noted.map(({ pid }) => pid).sort()).toEqual(
			three
				.starts()
				.slice(1)
				.map(({ pid }) => pid)
				.sort(),
		);
		const next = createLocalClaudeBackground({
			end: stop,
			stateFile: three.file("background.json"),
		});
		fs.writeFileSync(
			three.file("background.json"),
			JSON.stringify(noted.map((entry) => ({ ...entry, app: 1 }))),
		);
		next.recover();
		await until("both to end", () =>
			three.starts().every(({ pid }) => !alive(pid)),
		);

		const quit = computer();
		await quit.run("one");
		quit.kept.endAll();
		await until("quit", () => !alive((quit.starts()[0] as Line).pid));
	}, 60_000);
});

describe("a CLI started while the person types", () => {
	it("connects ahead, sends nothing, and takes the message", async () => {
		const c = computer({ env: { FAKE_CONNECT_MS: "1200" } });
		await c.run("one");
		c.kept.end(CHAT);
		expect(await c.ahead()).toBe(true);
		// Typing on starts no second one.
		expect(await c.ahead()).toBe(false);
		await delay(1_500);
		expect(c.texts()).toEqual(["one"]);
		const sent = Date.now();
		let read = 0;
		const { items } = await c.run("two", {
			progress: (next) => {
				if (!read && answered(next).length) read = Date.now() - sent;
			},
		});
		expect(answered(items)).toEqual(["answer to: two"]);
		expect(c.starts()).toHaveLength(2);
		expect(c.starts()[1]?.start).toContain("--resume");
		expect(read).toBeLessThan(1_200);
	}, 30_000);

	it("is not used when the message is sent with something else, and not started for it", async () => {
		const c = computer();
		await c.run("one");
		c.kept.end(CHAT);
		expect(await c.ahead({ model: "opus" })).toBe(false);
		expect(await c.ahead({ model: "sonnet", reasoning: "high" })).toBe(false);
		expect(await c.ahead()).toBe(true);
		const { items } = await c.run("two", { model: "opus" });
		expect(answered(items)).toEqual(["answer to: two"]);
		expect(c.starts()).toHaveLength(3);
	}, 30_000);

	it("never starts beside a running turn, a kept CLI or a command left running, or without a turn before", async () => {
		const c = computer();
		expect(await c.ahead()).toBe(false);
		let stopped = false;
		const turn = c.run("hold on", { renew: () => (stopped ? "cancel" : "ok") });
		await until("it to run", () => c.texts().length === 1);
		expect(await c.ahead()).toBe(false);
		stopped = true;
		await turn;
		await c.run("one");
		expect(await c.ahead()).toBe(false);
		await c.run("leave a command");
		expect(await c.ahead()).toBe(false);
	}, 30_000);
});

describe("tool servers that are slow or gone", () => {
	it("are given up on after ten seconds, unless the person set their own limit", async () => {
		const c = computer();
		await c.run("one");
		await c.run("two", { env: { MCP_TIMEOUT: "45000" } });
		expect(c.starts().map((line) => line.timeout)).toEqual(["10000", "45000"]);
	}, 30_000);

	it("are named while the message waits for them, and only then", async () => {
		const c = computer({ env: { FAKE_CONNECT_MS: "2000" } });
		const seen = new Set<string>();
		const { items } = await c.run("one", {
			progress: (next) => {
				const step = liveStepOf(next);
				if (step) seen.add(liveStepLabel(step, null));
			},
		});
		expect([...seen]).toEqual(["Connecting to PostHog"]);
		expect(liveStepOf(items)).toBeNull();
		seen.clear();
		await c.run("two");
		expect([...seen]).toEqual([]);
	}, 30_000);
});

describe("a CLI started while the person types the first message of a thread", () => {
	const NEXT = "33333333-2222-4222-8222-222222222222";
	const OTHER = "44444444-2222-4222-8222-222222222222";

	it("starts in the thread's own worktree, asks nothing, and takes the message", async () => {
		const c = computer({ env: { FAKE_CONNECT_MS: "1200" } });
		await c.run("one");
		expect(await c.fresh(NEXT)).toBe(true);
		expect(await c.fresh(NEXT)).toBe(false);
		await delay(1_500);
		expect(c.texts()).toEqual(["one"]);
		const sent = Date.now();
		let read = 0;
		const { outcome, items } = await c.run("two", {
			chat: NEXT,
			progress: (next) => {
				if (!read && answered(next).length) read = Date.now() - sent;
			},
		});
		expect(outcome).toBe("completed");
		expect(answered(items)).toEqual(["answer to: two"]);
		expect(c.starts()).toHaveLength(2);
		expect(c.starts()[1]?.start).not.toContain("--resume");
		expect(read).toBeLessThan(1_200);
		expect(fs.existsSync(path.join(c.worktree(NEXT), "README.md"))).toBe(true);
		// Its next message goes on in the same conversation.
		await c.run("three", { chat: NEXT });
		expect(c.starts()).toHaveLength(2);
	}, 30_000);

	it("leaves nothing behind when no message is sent: idle, another thread, another model", async () => {
		const c = computer({ newIdleMs: 400 });
		await c.run("one");
		const before = c.branches();
		expect(await c.fresh(NEXT)).toBe(true);
		expect(fs.existsSync(c.worktree(NEXT))).toBe(true);
		await until("idle", () => !fs.existsSync(c.worktree(NEXT)));
		await until("its branch", () => c.branches().length === before.length);
		expect(c.branches()).toEqual(before);
		// The thread's own CLI, which answered, stays.
		expect(c.kept.count()).toBe(1);

		expect(await c.fresh(NEXT)).toBe(true);
		expect(await c.fresh(OTHER)).toBe(true);
		await until("one at most", () => !fs.existsSync(c.worktree(NEXT)));
		expect(fs.existsSync(c.worktree(OTHER))).toBe(true);
		expect(await c.fresh(OTHER, { model: "opus" })).toBe(false);
		await until("none for opus", () => !fs.existsSync(c.worktree(OTHER)));
		expect(c.starts().filter(({ pid }) => alive(pid))).toHaveLength(1);
	}, 30_000);

	it("a commit made meanwhile: the thread starts from the new one", async () => {
		const c = computer();
		await c.run("one");
		expect(await c.fresh(NEXT)).toBe(true);
		fs.writeFileSync(path.join(c.folder, "new.txt"), "new");
		c.git("add", ".");
		c.git("commit", "-q", "-m", "second");
		const { outcome, items } = await c.run("two", { chat: NEXT });
		expect(outcome).toBe("completed");
		expect(answered(items)).toEqual(["answer to: two"]);
		expect(fs.existsSync(path.join(c.worktree(NEXT), "new.txt"))).toBe(true);
		expect(c.starts()).toHaveLength(3);
	}, 30_000);

	it("keeps a file someone put in the worktree before the message", async () => {
		const c = computer();
		await c.run("one");
		expect(await c.fresh(NEXT)).toBe(true);
		const file = path.join(c.worktree(NEXT), "mine.txt");
		fs.writeFileSync(file, "mine");
		c.kept.end(NEXT);
		await delay(500);
		expect(fs.readFileSync(file, "utf8")).toBe("mine");
	}, 30_000);

	it("starts none with low memory, for a folder no thread ran in, or where a checkout runs a hook", async () => {
		const first = computer();
		expect(await first.fresh(NEXT)).toBe(false);
		let low = false;
		const c = computer({ lowMemory: async () => low });
		await c.run("one");
		low = true;
		expect(await c.fresh(NEXT)).toBe(false);
		low = false;
		const hook = path.join(c.folder, ".git", "hooks", "post-checkout");
		fs.mkdirSync(path.dirname(hook), { recursive: true });
		fs.writeFileSync(hook, "#!/bin/sh\n", { mode: 0o755 });
		expect(await c.fresh(NEXT)).toBe(false);
		expect(fs.existsSync(c.worktree(NEXT))).toBe(false);
		expect(c.branches()).toHaveLength(2);
	}, 30_000);

	it("one an ended app left is removed at the next start, a used one is not", async () => {
		const c = computer();
		await c.run("one");
		expect(await c.fresh(NEXT)).toBe(true);
		await c.run("two", { chat: NEXT });
		expect(await c.fresh(OTHER)).toBe(true);
		await removeLeftWorktrees(c.env());
		expect(fs.existsSync(c.worktree(OTHER))).toBe(false);
		expect(fs.existsSync(c.worktree(NEXT))).toBe(true);
	}, 30_000);
});

describe("the first words of an answer", () => {
	it("are shown at once, not when the window its start opened ends", async () => {
		const c = computer();
		let shown = 0;
		let started = 0;
		await c.run("speak live", {
			progress: (next) => {
				if (!started) started = Date.now();
				if (!shown && answered(next).some((text) => text.includes("live")))
					shown = Date.now();
			},
		});
		const spoke = c.log().find((line) => line.spoke)?.spoke ?? 0;
		expect(spoke).toBeGreaterThan(0);
		expect(started).toBeLessThanOrEqual(spoke);
		expect(shown - spoke).toBeLessThan(80);
	}, 30_000);
});
