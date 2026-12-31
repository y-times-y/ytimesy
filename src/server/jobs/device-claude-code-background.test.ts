import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BackgroundCommandExit } from "#/domain/background-command";
import { liveStepLabel, liveStepOf } from "#/domain/live-step";
import type { SessionItem, UserMessageItem } from "#/domain/session-item";
import { runClaudeCodeOnComputer, stop } from "./device-claude-code";
import {
	type ClaudePids,
	createLocalClaudeBackground,
} from "./local-claude-background";

/**
 * A Claude Code turn whose reply is done while a command it started runs on
 * (a dev server): the turn ends, the CLI is kept with the command, and it can
 * be stopped. The CLI here is a stand-in that speaks the real one's lines
 * (2.1.354): replayed messages, tasks, control requests.
 */
const CHAT = "22222222-2222-4222-8222-222222222222";
const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('2.1.354 (Claude Code)'); process.exit(0); }
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(args) + '\\n');
const out = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
const session = args.includes('--fork-session') ? '33333333-3333-4333-8333-333333333333' : '11111111-1111-4111-8111-111111111111';
const say = (text) => {
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
  out({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: text, session_id: session });
};
const servers = new Map();
const serve = (id) => {
  const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  servers.set(id, child);
  fs.appendFileSync(process.env.FAKE_PIDS, child.pid + '\\n');
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tool-' + id, name: 'Bash', input: { command: 'npm run ' + id, run_in_background: true } }] } });
  out({ type: 'system', subtype: 'task_started', task_id: id, tool_use_id: 'tool-' + id, description: id, is_backgrounded: true });
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-' + id, content: 'running' }] } });
  child.on('exit', () => {
    servers.delete(id);
    out({ type: 'system', subtype: 'task_notification', task_id: id, status: 'failed', summary: id + ' failed with exit code 3', output_file: process.env.FAKE_OUTPUT });
    out({ type: 'system', subtype: 'init', session_id: session });
  });
};
const answer = (text) => {
  fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ text }) + '\\n');
  if (text.includes('serve two')) { serve('dev'); serve('api'); }
  else if (text.includes('serve')) serve('dev');
  // As 2.1.357 does it: no model turn, no words of its own.
  if (text === '/compact') {
    out({ type: 'system', subtype: 'status', status: 'compacting', session_id: session });
    out({ type: 'system', subtype: 'status', status: null, compact_result: 'success', session_id: session });
    out({ type: 'system', subtype: 'compact_boundary', session_id: session, compact_metadata: { trigger: 'manual', pre_tokens: 20085, post_tokens: 4262 } });
    return out({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, result: '', session_id: session });
  }
  const asks = () => out({ type: 'system', subtype: 'status', status: 'requesting', session_id: session });
  if (text.includes('drop the connection')) {
    asks();
    out({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, retry_delay_ms: 600, error_status: null, error: 'unknown', session_id: session });
    asks();
    slow = true;
    setTimeout(() => out({ type: 'stream_event', session_id: session, event: { type: 'message_start', message: { id: 'm' } } }), 700);
    return setTimeout(() => { slow = false; say('back'); pump(); }, 1400);
  }
  if (text.includes('wait in silence')) {
    asks();
    slow = true;
    return setTimeout(() => { slow = false; say('back'); pump(); }, 2500);
  }
  if (text.includes('say nothing')) return out({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: '', session_id: session });
  // Writes a long answer: a message with priority "now" cuts it, as in the real CLI.
  if (text.includes('at length')) {
    slow = true;
    // As --include-partial-messages prints it: each piece, then the block as far as it came.
    const said = text.includes('only think') ? '' : 'the whole long ';
    const id = 'msg_' + Date.now();
    const stream = (event) => out({ type: 'stream_event', session_id: session, event });
    stream({ type: 'message_start', message: { id } });
    stream({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Hm.' } });
    if (said) {
      out({ type: 'assistant', message: { id, role: 'assistant', content: [{ type: 'thinking', thinking: 'Hm.' }] } });
      for (const piece of text.includes('many pieces') ? 'the whole long '.split('').flatMap((letter) => [letter, ...Array(40).fill('')]).concat(Array(400).fill('.')) : ['the whole ', 'long ']) stream({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: piece } });
    }
    const block = (text) => out({ type: 'assistant', message: { id, role: 'assistant', content: [{ type: 'text', text }] } });
    const writing = setTimeout(() => {
      cut = null;
      slow = false;
      block('the whole long answer');
      out({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: 'the whole long answer', session_id: session });
      pump();
    }, text.includes('briefly') ? 600 : 5000);
    cut = () => {
      cut = null;
      clearTimeout(writing);
      slow = false;
      if (said) block(said);
      out({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 1, session_id: session });
    };
    return;
  }
  // Runs a command: what is written meanwhile is read right after it, in the same run.
  if (text.includes('run a command')) {
    slow = true;
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'cmd', name: text.includes('own tool') ? 'mcp__ytimesy__agent' : 'Bash', input: { command: 'sleep 1' } }] } });
    return setTimeout(() => {
      out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'cmd', content: 'ok' }] } });
      const read = inbox.splice(0);
      for (const event of read) out({ ...event, isReplay: true });
      slow = false;
      say('after the command: ' + read.map((event) => event.message.content[0].text).join(' + '));
    }, 900);
  }
  if (text.includes('slowly')) return setTimeout(() => { slow = false; say('done'); pump(); }, 700, (slow = true));
  say('answer to: ' + text.split('\\n').pop());
};
let slow = false;
let cut = null;
const inbox = [];
const pump = () => {
  while (!slow && inbox.length) {
    const event = inbox.shift();
    out({ ...event, isReplay: true });
    answer(event.message.content[0].text);
  }
};
out({ type: 'system', subtype: 'init', session_id: session });
// A resumed session first ends a run that read nothing.
if (args.includes('--resume')) {
  out({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, result: '', session_id: session, origin: { kind: 'task-notification' } });
  // The answer comes well after it.
  slow = true;
  setTimeout(() => { slow = false; pump(); }, 1200);
}
let buffer = '';
const streaming = args.includes('--input-format');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  if (!streaming) return;
  for (let end; (end = buffer.indexOf('\\n')) >= 0; ) {
    const event = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (event.type === 'control_request' && event.request.subtype === 'get_context_usage') {
      out({ type: 'control_response', response: { subtype: 'success', request_id: event.request_id, response: { totalTokens: 21000, maxTokens: 400000, autoCompactThreshold: 367000, isAutoCompactEnabled: true, autocompactSource: 'experiment', model: 'claude-opus-5-6', messageBreakdown: { toolCallTokens: 50, toolResultTokens: 450, assistantMessageTokens: 300, userMessageTokens: 200 } } } });
    } else if (event.type === 'control_request' && event.request.subtype === 'mcp_status') {
      out({ type: 'control_response', response: { subtype: 'success', request_id: event.request_id, response: { mcpServers: [] } } });
    } else if (event.type === 'control_request') {
      fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(event.request) + '\\n');
      if (event.request.subtype === 'stop_task') servers.get(event.request.task_id)?.kill();
    } else {
      fs.appendFileSync(process.env.FAKE_LOG + '.written', JSON.stringify({ written: event.message.content[0].text, priority: event.priority }) + '\\n');
      inbox.push(event);
      if (event.priority === 'now') cut?.();
      pump();
    }
  }
});
process.stdin.on('end', () => { if (!streaming) answer(buffer); if (!servers.size && !slow) process.exit(0); });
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
		await new Promise((done) => setTimeout(done, 25));
	}
}

function computer() {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cc-bg-"));
	cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
	const folder = path.join(root, "repo");
	fs.mkdirSync(folder);
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: folder, stdio: "ignore" });
	git("init", "-q", "-b", "main");
	git("config", "user.email", "t@example.com");
	git("config", "user.name", "t");
	fs.writeFileSync(path.join(folder, "README.md"), "x");
	git("add", ".");
	git("commit", "-q", "-m", "init");
	const file = (name: string) => path.join(root, name);
	fs.writeFileSync(file("claude"), FAKE_CLAUDE, { mode: 0o755 });
	fs.writeFileSync(file("output.txt"), "listening\ncrashed\n");
	const closed: BackgroundCommandExit[] = [];
	let pids: ClaudePids = { parked: [], running: [] };
	const background = createLocalClaudeBackground({
		end: stop,
		stateFile: file("background.json"),
		closed: (_chat, exit) => closed.push(exit),
		onPids: (next) => {
			pids = next;
		},
	});
	cleanups.push(() => background.stopAll());
	const lines = (name: string) =>
		fs.existsSync(file(name))
			? fs.readFileSync(file(name), "utf8").trim().split("\n")
			: [];
	let turns = 0;
	const run = async (
		text: string,
		extra: {
			queuedSends?: unknown;
			keep?: boolean;
			taskWaitMs?: number;
			finalize?: "completed" | "cancelled";
			progress?: (items: readonly SessionItem[]) => void;
			stopped?: () => boolean;
			reach?: { probe: () => Promise<boolean>; quietMs?: number };
		} = {},
	) => {
		const id = `turn-${++turns}`;
		let items: SessionItem[] = [];
		let messages: unknown[] = [];
		const outcome = await runClaudeCodeOnComputer(
			{
				turn: { id, session_id: CHAT, model_id: "sonnet" },
				history: async () => ({
					items: [{ kind: "userMessage", id: `u-${id}`, text }],
					messages: [{ role: "user", content: text }],
				}),
				port: async () => ({ folder }),
				renew: async () => (extra.stopped?.() ? "cancel" : "ok"),
				wasStopped: () => false,
				publishProgress: extra.progress ?? (() => undefined),
				queuedSends: extra.queuedSends ?? null,
				finalize: async (
					state: string,
					next: SessionItem[],
					saved: unknown[],
				) => {
					items = next;
					messages = saved;
					return extra.finalize ?? state;
				},
			} as never,
			{
				allowed: () => true,
				bin: file("claude"),
				pollMs: 50,
				...(extra.keep === false ? {} : { background }),
				...(extra.taskWaitMs ? { taskWaitMs: extra.taskWaitMs } : {}),
				...(extra.reach ? { reach: extra.reach } : {}),
				env: {
					...process.env,
					HOME: root,
					YTIMESY_STATE_DIR: file("state"),
					FAKE_LOG: file("log"),
					FAKE_PIDS: file("pids"),
					FAKE_OUTPUT: file("output.txt"),
				},
			},
		);
		return { outcome, items, messages };
	};
	return {
		run,
		background,
		closed,
		file,
		keptPids: () => pids.parked,
		runningPids: () => pids.running,
		servers: () => lines("pids").filter(Boolean).map(Number),
		log: () => lines("log").map((line) => JSON.parse(line)),
		written: () => lines("log.written").map((line) => JSON.parse(line)),
	};
}

const commands = (items: readonly SessionItem[]) =>
	items.flatMap((item) =>
		item.kind === "dynamicToolCall" && item.background ? [item.background] : [],
	);

describe("a Claude Code turn that leaves a command running", () => {
	it("ends with its answer, keeps the command alive on its card, and its end is told once", async () => {
		const c = computer();
		const { outcome, items } = await c.run("serve it");
		expect(outcome).toBe("completed");
		const [command] = commands(items);
		expect(command).toMatchObject({ label: "dev" });
		expect(command?.id).toMatch(/^claude-/);
		expect(command?.exitCode).toBeUndefined();
		const [server] = c.servers() as [number];
		expect(alive(server)).toBe(true);
		expect(c.keptPids()).toHaveLength(1);

		process.kill(server);
		await until("the end", () => c.closed.length === 1);
		expect(c.background.untold(CHAT)).toEqual([command?.id]);
		expect(c.background.take(CHAT)).toMatchObject([
			{ id: command?.id, exitCode: 3, lastLines: "listening\ncrashed" },
		]);
		expect(c.background.take(CHAT)).toEqual([]);
		// Nothing is left for the CLI to do: it is not kept.
		expect(c.keptPids()).toEqual([]);
	}, 30_000);

	it("goes on in a copy of the session while the command runs, and is told it still runs", async () => {
		const c = computer();
		await c.run("serve it");
		const next = await c.run("and now?");
		expect(next.outcome).toBe("completed");
		// The empty run a resumed session ends first is not the answer.
		expect(next.messages.at(-1)).toMatchObject({
			role: "assistant",
			content: "answer to: and now?",
		});
		const [, , args, asked] = c.log();
		expect(args).toContain("--fork-session");
		const [{ commandId } = { commandId: "" }] = c.background.running(CHAT);
		expect(asked.text).toMatch(/still running.*`dev` \(\d+s, id claude-/);
		expect(asked.text).toContain(`id ${commandId}`);
		expect(alive(c.servers()[0] as number)).toBe(true);

		c.background.stopAll();
		await until("the server to end", () => !alive(c.servers()[0] as number));
		await c.run("later");
		const later = c.log().filter(Array.isArray).at(-1);
		// The chat went on in the copy, which nothing writes to beside it any more.
		expect(later).toContain("33333333-3333-4333-8333-333333333333");
		expect(later).not.toContain("--fork-session");
	}, 30_000);

	it("stops one of two alone at the person's request, without telling the chat", async () => {
		const c = computer();
		const { items } = await c.run("serve two");
		const [dev, api] = commands(items);
		const [devPid, apiPid] = c.servers() as [number, number];
		expect(c.background.stop(dev?.id as string)).toBe(true);
		await until("the first to end", () => !alive(devPid));
		await until("its card", () => c.closed.length === 1);
		expect(alive(apiPid)).toBe(true);
		expect(c.closed[0]).toMatchObject({ id: dev?.id, exitCode: "interrupted" });
		expect(c.background.untold(CHAT)).toEqual([]);
		// The CLI's own follow-up turn is cut off as it begins.
		await until("the interrupt", () =>
			c.log().some((line) => line.subtype === "interrupt"),
		);
		expect(c.background.stop(api?.id as string)).toBe(true);
		await until("the second to end", () => !alive(apiPid));
		expect(c.background.stop(api?.id as string)).toBe(false);
	}, 30_000);

	it("answers the next message after its command was cut off, and never ends a turn as done with nothing said", async () => {
		const c = computer();
		await c.run("serve it", { finalize: "cancelled" });
		const next = await c.run("can you delete this");
		expect(next.outcome).toBe("completed");
		expect(next.messages.at(-1)).toMatchObject({
			content: "answer to: can you delete this",
		});
		const empty = await c.run("say nothing");
		expect(empty.outcome).toBe("failed");
		expect(empty.items.at(-1)).toMatchObject({
			kind: "error",
			message: "Claude Code ended without an answer. Send again.",
		});
	}, 30_000);

	it("does not keep the CLI of a turn that did not settle as completed", async () => {
		const c = computer();
		await c.run("serve it", { finalize: "cancelled" });
		await until("the server to end", () => !alive(c.servers()[0] as number));
		expect(c.keptPids()).toEqual([]);
	}, 30_000);

	it("a turn that may not leave commands behind waits for them, up to its bound", async () => {
		const c = computer();
		const { outcome, items } = await c.run("serve it", {
			keep: false,
			taskWaitMs: 300,
		});
		expect(outcome).toBe("completed");
		expect(commands(items)).toEqual([]);
		await until("the server to end", () => !alive(c.servers()[0] as number));
	}, 30_000);

	it("notes the CLI of a turn still running, so the app ends it when it closes", async () => {
		const c = computer();
		const turn = c.run("think slowly, serve it");
		await until("its server", () => c.servers().length === 1);
		expect(c.runningPids()).toHaveLength(1);
		const kept = JSON.parse(fs.readFileSync(c.file("background.json"), "utf8"));
		expect(kept).toMatchObject([{ pid: c.runningPids()[0], app: process.pid }]);
		// Another runner of this same app starts meanwhile: it leaves the turn alone.
		const ended: number[] = [];
		createLocalClaudeBackground({
			end: () => undefined,
			stateFile: c.file("background.json"),
			commandLine: () => kept[0].marker,
			killGroup: (pid) => ended.push(pid),
		}).recover();
		expect(ended).toEqual([]);
		await turn;
		expect(c.runningPids()).toEqual([]);
		expect(c.keptPids()).toHaveLength(1);
	}, 30_000);

	it("closes what a killed app left: only a process that is still that CLI is ended", () => {
		const c = computer();
		fs.writeFileSync(
			c.file("background.json"),
			JSON.stringify(
				[
					["claude-a", 101, "/tmp/mcp-a.json"],
					["claude-b", 102, "/tmp/mcp-b.json"],
				].map(([commandId, pid, marker]) => ({
					chatId: CHAT,
					commandId,
					pid,
					marker,
					label: "npm run dev",
					startedAt: 1,
				})),
			),
		);
		const ended: number[] = [];
		const closed: string[] = [];
		createLocalClaudeBackground({
			end: () => undefined,
			stateFile: c.file("background.json"),
			closed: (_chat, exit) => closed.push(`${exit.id} ${exit.exitCode}`),
			commandLine: (pid) =>
				pid === 101 ? "claude -p --mcp-config /tmp/mcp-a.json" : "vim notes",
			killGroup: (pid) => ended.push(pid),
		}).recover();
		expect(ended).toEqual([101]);
		expect(closed).toEqual(["claude-a interrupted", "claude-b interrupted"]);
		expect(fs.readFileSync(c.file("background.json"), "utf8")).toBe("[]");
	});
});

/** A chat's queue as the running turn sees it, and a way to send into it now. */
function sendsNow() {
	let waiting: { item: UserMessageItem; text: string }[] = [];
	let told = () => {};
	const taken: string[] = [];
	return {
		taken,
		waiting: () => waiting.length,
		send(...texts: string[]) {
			waiting = [
				...waiting,
				...texts.map((text) => ({
					item: {
						kind: "userMessage",
						id: `sent-${text}`,
						text,
					} as unknown as UserMessageItem,
					text,
				})),
			];
			told();
		},
		link: {
			released: () => waiting,
			taken: (id: string) => {
				taken.push(id);
				waiting = waiting.filter(({ item }) => item.id !== id);
			},
			onRelease: (listener: () => void) => {
				told = listener;
				return () => undefined;
			},
		},
	};
}

const shown = (item: SessionItem) =>
	`${item.kind}: ${
		item.kind === "reasoning"
			? item.summaries.join("")
			: "text" in item
				? item.text
				: ""
	}`;

describe("the answer as Claude Code writes it", () => {
	it("is in the chat while it is written, and the complete one adds no second copy", async () => {
		const c = computer();
		const seen: string[][] = [];
		const { items } = await c.run("briefly, at length", {
			progress: (now) => seen.push(now.map(shown)),
		});
		const user = "userMessage: briefly, at length";
		expect(seen).toContainEqual([user, "reasoning: Hm."]);
		expect(seen).toContainEqual([
			user,
			"reasoning: Hm.",
			"agentMessage: the whole long ",
		]);
		expect(items.map(shown)).toEqual([
			user,
			"reasoning: Hm.",
			"agentMessage: the whole long answer",
		]);
	}, 30_000);

	it("is written to the chat a few times a second, not once per piece", async () => {
		const c = computer();
		let writes = 0;
		await c.run("briefly, at length, many pieces", {
			progress: () => writes++,
		});
		expect(writes).toBeGreaterThan(0);
		expect(writes).toBeLessThan(10);
	}, 30_000);

	it("of a helper too, whose Claude Code keeps no commands running", async () => {
		const c = computer();
		const seen: string[] = [];
		await c.run("briefly, at length", {
			keep: false,
			progress: (now) => seen.push(...now.map(shown)),
		});
		expect(c.log()[0]).toContain("--include-partial-messages");
		expect(seen).toContain("agentMessage: the whole long ");
	}, 30_000);

	it("stays as far as it came when the person stops it", async () => {
		const c = computer();
		let stopped = false;
		const { outcome, items } = await c.run("explain at length", {
			progress: (now) => {
				if (JSON.stringify(now).includes("the whole long ")) stopped = true;
			},
			stopped: () => stopped,
		});
		expect(outcome).toBe("cancelled");
		expect(items.at(-1)).toMatchObject({
			kind: "agentMessage",
			text: "the whole long ",
			streaming: false,
		});
	}, 30_000);
});

describe("Send now while Claude Code works", () => {
	it("while it writes: its answer is cut and it reads the message at once, in the same turn", async () => {
		const c = computer();
		const sends = sendsNow();
		const running = c.run("explain at length", { queuedSends: sends.link });
		await until("it writes", () =>
			c.log().some((line) => line.text === "explain at length"),
		);
		await new Promise((done) => setTimeout(done, 200));
		const sentAt = Date.now();
		sends.send("shorter");
		await until("read", () => sends.taken.length > 0);
		expect(Date.now() - sentAt).toBeLessThan(1_500);
		const { outcome, items, messages } = await running;
		expect(outcome).toBe("completed");
		// What the person was reading stays, once, before the message that cut it.
		expect(items.map(shown)).toEqual([
			"userMessage: explain at length",
			"reasoning: Hm.",
			"agentMessage: the whole long ",
			"userMessage: shorter",
			"agentMessage: answer to: shorter",
		]);
		expect(messages).toMatchObject([
			{ role: "user", content: "explain at length" },
			{ role: "assistant", content: "the whole long " },
			{ role: "user", content: "shorter" },
			{ role: "assistant", content: "answer to: shorter" },
		]);
	}, 30_000);

	it("while it only thinks: nothing of that is left", async () => {
		const c = computer();
		const sends = sendsNow();
		const running = c.run("only think at length", { queuedSends: sends.link });
		await until("it thinks", () => c.log().some((line) => line.text));
		await new Promise((done) => setTimeout(done, 200));
		sends.send("shorter");
		const { items, messages } = await running;
		expect(items.map(shown)).toEqual([
			"userMessage: only think at length",
			"userMessage: shorter",
			"agentMessage: answer to: shorter",
		]);
		expect(messages).toHaveLength(3);
	}, 30_000);

	it("while one of ytimesy's own tools runs, which the chat shows no event for: it is not cut off either", async () => {
		const c = computer();
		const sends = sendsNow();
		const running = c.run("use an own tool, run a command", {
			queuedSends: sends.link,
		});
		await until("it runs", () => c.log().some((line) => line.text));
		await new Promise((done) => setTimeout(done, 200));
		sends.send("one");
		expect((await running).outcome).toBe("completed");
		expect(c.written().map((line) => line.priority ?? "after it")).toEqual([
			"after it",
			"after it",
		]);
	}, 30_000);

	it("while a command runs: the command is left alone and several messages are read right after it, in order", async () => {
		const c = computer();
		const sends = sendsNow();
		const running = c.run("run a command", { queuedSends: sends.link });
		await until("it runs", () =>
			c.log().some((line) => line.text === "run a command"),
		);
		await new Promise((done) => setTimeout(done, 200));
		sends.send("one");
		sends.send("two", "three");
		const { outcome, items } = await running;
		expect(outcome).toBe("completed");
		expect(sends.taken).toEqual(["sent-one", "sent-two", "sent-three"]);
		expect(
			c.written().filter((line) => line.priority),
			"nothing asked it to drop the command",
		).toEqual([]);
		// Shown where they were read: after the command, before the answer.
		expect(
			items.flatMap((item) =>
				item.kind === "userMessage"
					? [item.text]
					: item.kind === "dynamicToolCall"
						? ["(command)"]
						: item.kind === "agentMessage"
							? [item.text]
							: [],
			),
		).toEqual([
			"run a command",
			"(command)",
			"one",
			"two",
			"three",
			"after the command: one + two + three",
		]);
	}, 30_000);

	it("sent before it has read the turn's own message: it is given after that one, never instead of it", async () => {
		const c = computer();
		const sends = sendsNow();
		sends.send("early");
		const { outcome } = await c.run("explain at length", {
			queuedSends: sends.link,
		});
		expect(outcome).toBe("completed");
		expect(c.written().map((line) => line.written)).toEqual([
			"explain at length",
			"early",
		]);
		expect(sends.taken).toEqual(["sent-early"]);
	}, 30_000);

	it("gives the message to the running CLI; it leaves the queue once the CLI has read it", async () => {
		const c = computer();
		const item = {
			kind: "userMessage",
			id: "queued-1",
			text: "shorter please",
		} as unknown as UserMessageItem;
		let waiting = [{ item, text: "shorter please" }];
		const taken: string[] = [];
		const { outcome, items, messages } = await c.run("think slowly", {
			queuedSends: {
				released: () => waiting,
				taken: (id: string) => {
					taken.push(id);
					waiting = [];
				},
				onRelease: () => () => undefined,
			},
		});
		expect(outcome).toBe("completed");
		expect(taken).toEqual(["queued-1"]);
		expect(items.filter((entry) => entry.id === "queued-1")).toHaveLength(1);
		expect(c.log().filter((line) => line.text)).toHaveLength(2);
		expect(messages).toMatchObject([
			{ role: "user", content: "think slowly" },
			{ role: "assistant", content: "done" },
			{ role: "user", content: "shorter please" },
			{ role: "assistant", content: "answer to: shorter please" },
		]);
	}, 30_000);
});

describe("the context of a Claude Code chat", () => {
	const contextOf = (items: readonly SessionItem[]) =>
		items.find((item) => item.kind === "userMessage")?.contextUsage;

	it("shows Claude Code's own breakdown and compacting point, in the model's whole window", async () => {
		const c = computer();
		const { outcome, items } = await c.run("hello");
		expect(outcome).toBe("completed");
		expect(contextOf(items)).toEqual({
			compacting: false,
			context: {
				last: { totalTokens: 21000 },
				modelContextWindow: 1000000,
				compactAtTokens: 367000,
				parts: { instructions: 20000, messages: 500, work: 500 },
			},
		});
	}, 30_000);

	it("compacts when asked to, and says so", async () => {
		const c = computer();
		await c.run("hello");
		const { outcome, items } = await c.run("/compact");
		expect(outcome).toBe("completed");
		expect(c.log()).toContainEqual({ text: "/compact" });
		expect(items.at(-1)).toMatchObject({
			kind: "agentMessage",
			text: "Compacted the conversation.",
		});
		expect(contextOf(items)?.compacting).toBe(false);
	}, 30_000);
});

describe("a model request that gets no answer", () => {
	const said = () => {
		const labels: string[] = [];
		return {
			labels,
			progress: (items: readonly SessionItem[]) => {
				const step = liveStepOf(items);
				const label = step ? liveStepLabel(step, null) : "";
				if (labels.at(-1) !== label) labels.push(label);
			},
		};
	};

	it("says that the connection dropped until the model answers", async () => {
		const { labels, progress } = said();
		const { outcome, items } = await computer().run("drop the connection", {
			progress,
		});
		expect(outcome).toBe("completed");
		const at = labels.indexOf("Connection dropped, retrying");
		expect(at).toBeGreaterThan(-1);
		expect(labels[at + 1]).toBe("Thinking");
		expect(items.some((item) => "step" in item)).toBe(false);
	}, 30_000);

	it("says that Claude cannot be reached while this computer measures it", async () => {
		const { labels, progress } = said();
		const answers = [true, false, false, true];
		await computer().run("wait in silence", {
			progress,
			reach: { probe: async () => answers.shift() ?? true, quietMs: 300 },
		});
		const at = labels.indexOf("Can't reach Claude, still trying");
		expect(at).toBeGreaterThan(-1);
		expect(labels[at + 1]).toBe("Thinking");
	}, 30_000);

	it("keeps Thinking through the same silence when the connection works", async () => {
		const { labels, progress } = said();
		let asked = 0;
		await computer().run("wait in silence", {
			progress,
			reach: {
				probe: async () => {
					asked++;
					return true;
				},
				quietMs: 300,
			},
		});
		expect(asked).toBeGreaterThan(1);
		expect(labels.filter(Boolean)).toEqual(["Thinking"]);
	}, 30_000);
});
