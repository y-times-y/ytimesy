import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";
import { CLAUDE_AGENT_RUNNER_SCRIPT } from "./claude-agent-runner";
import { CLAUDE_FEED_PROTOCOL } from "./claude-feed";

// The runner program with its prompt as an open stream (options.json
// openStream, which nothing sets yet), against an edge of its own on this
// machine. The first part plays the SDK. The second runs the real one with the
// real Claude Code and a scripted model, no login and no cost:
// YTIMESY_REAL_CLAUDE_SDK=<folder with node_modules/@anthropic-ai/claude-agent-sdk>.
const SDK = process.env.YTIMESY_REAL_CLAUDE_SDK;
const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});
const listen = async (server: Server) => {
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	cleanups.push(() => {
		server.closeAllConnections();
		server.close();
	});
	return `127.0.0.1:${(server.address() as AddressInfo).port}`;
};

/**
 * What the chat's object does for the runner: says over the feed what waits,
 * and hands it out over HTTP. A message counts as taken only once it was
 * answered, so two overlapping questions would both get it.
 */
async function edge(answerMs = 100) {
	let waiting: { id: string; text: string }[] = [];
	const sockets = new Set<WebSocket>();
	const tell = () => {
		const key = waiting.map(({ id }) => id).join(",");
		for (const socket of sockets)
			socket.send(JSON.stringify({ type: "inbox", key }));
	};
	const server = createServer(async (request, response) => {
		let asked = "";
		for await (const chunk of request) asked += chunk;
		// Claude Code's own MCP handshake: this edge serves no tools.
		if (!asked.includes('"ytimesy/inbox"')) {
			response.writeHead(404).end();
			return;
		}
		const given = waiting;
		await delay(answerMs);
		waiting = waiting.filter((message) => !given.includes(message));
		response.setHeader("content-type", "application/json");
		response.end(
			JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				result: { text: given.map(({ text }) => text).join("\n") },
			}),
		);
		tell();
	});
	const feed = new WebSocketServer({
		server,
		handleProtocols: (protocols) =>
			protocols.has(CLAUDE_FEED_PROTOCOL) ? CLAUDE_FEED_PROTOCOL : false,
	});
	feed.on("connection", (socket) => {
		let receivedTo = 0;
		socket.on("message", (data) => {
			const message = JSON.parse(String(data));
			if (message.type === "lines") receivedTo = message.to;
			socket.send(JSON.stringify({ type: "ack", receivedTo, mode: "quiet" }));
			if (message.type !== "hello") return;
			sockets.add(socket);
			tell();
		});
		socket.on("close", () => sockets.delete(socket));
	});
	return {
		address: await listen(server),
		left: () => waiting.map(({ text }) => text),
		send(text: string) {
			waiting = [...waiting, { id: text, text }];
			tell();
			return Date.now();
		},
	};
}

type Line = { type: string; [key: string]: unknown };

/** Runs the program as a chat's VM does; answers its lines and exit code. */
function run(input: {
	address: string;
	sdk: string | { source: string };
	openStream: boolean;
	env?: Record<string, string>;
}) {
	const root = mkdtempSync(join(tmpdir(), "claude-open-stream-"));
	cleanups.push(() => rmSync(root, { recursive: true, force: true }));
	const inputs = join(root, "inputs");
	const repo = join(root, "repo");
	mkdirSync(inputs);
	mkdirSync(repo);
	const file = (name: string, text: string) => {
		writeFileSync(join(inputs, name), text);
		return join(inputs, name);
	};
	file(
		"options.json",
		JSON.stringify({
			model: "sonnet",
			disallowedTools: [],
			openStream: input.openStream,
			feed: {
				url: `ws://${input.address}/feed`,
				turnId: "22222222-2222-4222-8222-222222222222",
				run: 1,
			},
		}),
	);
	file(
		"mcp.json",
		JSON.stringify({
			mcpServers: {
				ytimesy: {
					type: "http",
					url: `http://${input.address}/mcp`,
					headers: { Authorization: "Bearer ytcc1.body.signature" },
				},
			},
		}),
	);
	file("system", "Local test.");
	file("prompt", "FIRST-TASK");
	const child = spawn(
		process.execPath,
		[
			file("runner.mjs", CLAUDE_AGENT_RUNNER_SCRIPT),
			typeof input.sdk === "string"
				? input.sdk
				: file("sdk.mjs", input.sdk.source),
			inputs,
			repo,
		],
		{
			env: {
				PATH: process.env.PATH ?? "",
				TMPDIR: tmpdir(),
				HOME: root,
				CLAUDE_CONFIG_DIR: join(root, ".claude"),
				...input.env,
			},
		},
	);
	cleanups.push(() => child.kill("SIGKILL"));
	let out = "";
	let err = "";
	child.stdout.on("data", (data) => {
		out += data;
	});
	child.stderr.on("data", (data) => {
		err += data;
	});
	return new Promise<{ code: number | null; err: string; lines: Line[] }>(
		(done) =>
			child.on("close", (code) =>
				done({
					code,
					err,
					lines: out
						.trim()
						.split("\n")
						.filter(Boolean)
						.map((line) => JSON.parse(line)),
				}),
			),
	);
}
const results = (lines: Line[]) =>
	lines.filter((line) => line.type === "result");
const count = (text: string, word: string) => text.split(word).length - 1;

describe("the runner's open message stream", () => {
	// Plays Claude Code: a "now" message cuts the answer being written, which
	// ends in a result of its own; the message is then read, and answered. The
	// answer starts being written when the edge has a feed connection to use.
	const sdk = (writingMs: number) => ({
		source: `const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
export async function* query({ prompt, options }) {
	if (typeof prompt === "string") {
		yield { type: "system", subtype: "init" };
		await sleep(${writingMs});
		const stop = await options.hooks.Stop[0].hooks[0]();
		yield { type: "result", result: "string:" + (stop.reason ?? "") };
		return;
	}
	const read = [];
	const input = prompt[Symbol.asyncIterator]();
	read.push((await input.next()).value.message.content);
	let next = input.next();
	yield { type: "system", subtype: "init" };
	for (;;) {
		const cut = await Promise.race([next, sleep(${writingMs})]);
		if (!cut) break;
		yield { type: "result", subtype: "error_during_execution", is_error: true, result: "cut" };
		yield { type: "system", subtype: "init" };
		if (cut.value.priority !== "now") throw new Error("not now");
		read.push(cut.value.message.content);
		next = input.next();
		yield { type: "user", isReplay: true, uuid: cut.value.uuid, message: cut.value.message };
	}
	yield { type: "result", result: read.join("|") };
	const after = await next;
	if (!after.done) throw new Error("a message after the end");
}`,
	});

	it("hands over what is sent while Claude Code writes, and ends once", async () => {
		const chat = await edge();
		const ended = run({
			address: chat.address,
			sdk: sdk(3_000),
			openStream: true,
		});
		await delay(1_000);
		chat.send("SENT-1");
		const { code, err, lines } = await ended;
		expect(err).toBe("");
		expect(code).toBe(0);
		expect(results(lines)).toEqual([
			{ type: "result", result: "FIRST-TASK|SENT-1" },
		]);
		expect(lines.some((line) => line.isReplay)).toBe(false);
		expect(chat.left()).toEqual([]);
	}, 20_000);

	it("counts what a cut run used: its finished calls, and the call that was cut", async () => {
		const chat = await edge();
		// What the real one prints (2.1.x, SDK 0.3.321): a cut call ends without a
		// stop reason, and its run's result counts the finished calls only.
		const usage = (n: number, output: number) => ({
			input_tokens: n * 100,
			cache_read_input_tokens: n * 1_000,
			cache_creation_input_tokens: n * 10,
			output_tokens: output,
		});
		const source = `const usage = ${usage.toString()};
export async function* query({ prompt, options }) {
	const event = (event, parent = null) => ({ type: "stream_event", parent_tool_use_id: parent, event });
	const begin = (n) => event({ type: "message_start", message: { id: "m" + n, usage: usage(n, 1) } });
	const end = (stop_reason, output) => event({ type: "message_delta", delta: { stop_reason }, usage: { output_tokens: output } });
	const words = (text) => event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
	if (!options.includePartialMessages) throw new Error("no partial messages");
	const input = prompt[Symbol.asyncIterator]();
	await input.next();
	yield { type: "system", subtype: "init" };
	yield begin(1);
	yield words("finished");
	yield end("tool_use", 7);
	yield begin(2);
	yield words("x".repeat(300));
	yield { ...begin(9), parent_tool_use_id: "a subagent's own" };
	yield words("y".repeat(100));
	const sent = (await input.next()).value;
	yield end(null, 0);
	yield event({ type: "message_stop" });
	yield { type: "result", subtype: "error_during_execution", is_error: true, usage: usage(1, 7) };
	yield { type: "system", subtype: "init" };
	yield { type: "user", isReplay: true, uuid: sent.uuid, message: sent.message };
	yield begin(3);
	yield words("done");
	yield end("end_turn", 21);
	yield { type: "result", subtype: "success", result: "done", usage: { ...usage(3, 21), service_tier: "standard" } };
}`;
		const ended = run({
			address: chat.address,
			sdk: { source },
			openStream: true,
		});
		await delay(700);
		chat.send("SENT-1");
		const { code, err, lines } = await ended;
		expect(err).toBe("");
		expect(code).toBe(0);
		expect(lines.map((line) => line.type)).toEqual([
			"system",
			"system",
			"result",
		]);
		// Written by the cut call: 400 characters, about 100 tokens.
		expect(results(lines)[0]).toMatchObject({
			usage: { ...usage(6, 7 + 100 + 21), service_tier: "standard" },
		});
	}, 20_000);

	it("without the option the prompt is a string, as today", async () => {
		const chat = await edge();
		const ended = run({
			address: chat.address,
			sdk: sdk(1_500),
			openStream: false,
		});
		await delay(700);
		chat.send("SENT-1");
		const { code, lines } = await ended;
		expect(code).toBe(0);
		expect(results(lines)).toEqual([
			{ type: "result", result: "string:SENT-1" },
		]);
	}, 20_000);
});

type Reply = { command: string } | { words: number; silentMs?: number };

/** A model that answers each call of the main loop with the next scripted reply. */
async function model(script: (call: number, said: string) => Reply) {
	const calls: { at: number; said: string }[] = [];
	const answer = async (body: string, response: ServerResponse) => {
		const asked = JSON.parse(body || "{}") as {
			tools?: { name: string }[];
			messages?: unknown;
		};
		const said = JSON.stringify(asked.messages ?? "");
		const main = asked.tools?.some((tool) => tool.name === "Bash");
		if (main) calls.push({ at: Date.now(), said });
		const call = calls.length;
		const reply: Reply = main ? script(call, said) : { words: 1 };
		const send = (type: string, data: object) =>
			response.write(
				`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`,
			);
		response.writeHead(200, { "content-type": "text/event-stream" });
		send("message_start", {
			message: {
				id: `msg_${Math.random().toString(36).slice(2)}`,
				type: "message",
				role: "assistant",
				model: "m",
				content: [],
				stop_reason: null,
				stop_sequence: null,
				// Told apart by call: 100, 200, ... in; what it wrote comes at its end.
				usage: {
					input_tokens: call * 100,
					cache_read_input_tokens: call * 1_000,
					cache_creation_input_tokens: call * 10,
					output_tokens: 1,
				},
			},
		});
		const tool = "command" in reply;
		if (!tool && reply.silentMs) await delay(reply.silentMs);
		send("content_block_start", {
			index: 0,
			content_block: tool
				? { type: "tool_use", id: `toolu_${call}`, name: "Bash", input: {} }
				: { type: "text", text: "" },
		});
		if (tool)
			send("content_block_delta", {
				index: 0,
				delta: {
					type: "input_json_delta",
					partial_json: JSON.stringify({ command: reply.command }),
				},
			});
		else
			for (let word = 0; word < reply.words && !response.closed; word++) {
				send("content_block_delta", {
					index: 0,
					delta: { type: "text_delta", text: `answer${call}-${word} ` },
				});
				if (reply.words > 1) await delay(250);
			}
		send("content_block_stop", { index: 0 });
		send("message_delta", {
			delta: {
				stop_reason: tool ? "tool_use" : "end_turn",
				stop_sequence: null,
			},
			usage: { output_tokens: call * 7 },
		});
		send("message_stop", {});
		response.end();
	};
	const server = createServer((request, response) => {
		let body = "";
		request.on("data", (chunk) => {
			body += chunk;
		});
		request.on("end", () => void answer(body, response).catch(() => {}));
	});
	return { calls, url: `http://${await listen(server)}` };
}

describe.skipIf(!SDK)("the real Claude Code on an open message stream", () => {
	const long = (call: number): Reply => ({ words: call === 1 ? 40 : 1 });
	const once = async (input: {
		moment: string;
		script: (call: number, said: string) => Reply;
		/** When each message is sent, counted from the first model call. */
		sendAt: number[];
		openStream?: boolean;
		answerMs?: number;
	}) => {
		const chat = await edge(input.answerMs);
		const { calls, url } = await model(input.script);
		const ended = run({
			address: chat.address,
			sdk: join(
				SDK as string,
				"node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs",
			),
			openStream: input.openStream ?? true,
			env: {
				ANTHROPIC_BASE_URL: url,
				ANTHROPIC_API_KEY: "sk-ant-not-a-key",
				CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
			},
		});
		const until = Date.now() + 60_000;
		while (!calls.length) {
			if (Date.now() > until) throw new Error("The model was never asked.");
			await delay(20);
		}
		const from = calls[0]?.at ?? 0;
		const sent: { text: string; at: number }[] = [];
		for (const at of input.sendAt) {
			await delay(Math.max(0, from + at - Date.now()));
			const text = `PELICAN-${sent.length + 1}.`;
			sent.push({ text, at: chat.send(text) });
		}
		const outcome = await ended;
		const endedAt = Date.now();
		const left = chat.left();
		const reads = sent.map(({ text, at }) => {
			const read = calls.find((call) => call.said.includes(text));
			return { text, seconds: read ? (read.at - at) / 1000 : null };
		});
		const last = calls.at(-1);
		console.info(
			`OPEN STREAM | ${input.moment} | read after ${reads.map(({ seconds }) => seconds?.toFixed(2) ?? "-").join(", ")} s | results ${results(outcome.lines).length} | model calls ${calls.length} | left ${left.length} | exit ${outcome.code}, ${((endedAt - (last?.at ?? 0)) / 1000).toFixed(1)} s after the last call | ${outcome.lines.map((line) => (line.type === "system" ? line.subtype : line.type)).join(" ")}`,
		);
		// True of every run: one end, and each message read once or still waiting for the next turn.
		expect(outcome.err).toBe("");
		expect(outcome.code).toBe(0);
		expect(results(outcome.lines)).toHaveLength(1);
		expect(results(outcome.lines)[0]).toMatchObject({ subtype: "success" });
		expect(count(last?.said ?? "", "FIRST-TASK")).toBe(1);
		// (Claude Code itself writes a Stop hook's reason into the request twice, so
		// this holds for the stream only.)
		for (const { text } of input.openStream === false ? [] : sent)
			expect(
				count(last?.said ?? "", text) + left.filter((l) => l === text).length,
				`${text} read once, or still waiting`,
			).toBe(1);
		if (input.openStream !== false) {
			// Every call of the run is counted, cut or not (call n read n * 100).
			const all = calls.length * (calls.length + 1) * 50;
			const { usage } = results(outcome.lines)[0] as unknown as {
				usage: Record<string, number>;
			};
			console.info(`USAGE | ${input.moment} | ${JSON.stringify(usage)}`);
			expect(usage.input_tokens).toBe(all);
			expect(usage.cache_read_input_tokens).toBe(all * 10);
			expect(outcome.lines.some((line) => line.type === "stream_event")).toBe(
				false,
			);
		}
		return { ...outcome, reads, calls, left };
	};

	it("today, for comparison: a message sent while it writes waits for the answer's end", async () => {
		const { reads } = await once({
			moment: "string prompt, while it writes",
			script: long,
			sendAt: [1_500],
			openStream: false,
		});
		expect(reads[0]?.seconds).toBeGreaterThan(5);
	}, 90_000);

	it("while it writes", async () => {
		const { reads, calls, lines } = await once({
			moment: "while it writes",
			script: long,
			sendAt: [1_500],
		});
		console.info(
			`KEPT | ${lines
				.filter((line) => line.type === "assistant" || line.type === "user")
				.map((line) => JSON.stringify(line.message)?.slice(0, 300))
				.join("\n")}`,
		);
		expect(reads[0]?.seconds).toBeLessThan(2);
		expect(calls).toHaveLength(2);
	}, 90_000);

	it("before it has written anything", async () => {
		const { reads, calls } = await once({
			moment: "before a word",
			script: (call) =>
				call === 1 ? { words: 1, silentMs: 8_000 } : { words: 1 },
			sendAt: [1_500],
		});
		expect(reads[0]?.seconds).toBeLessThan(2);
		expect(calls).toHaveLength(2);
	}, 90_000);

	it("three at once while it writes", async () => {
		const { reads, left } = await once({
			moment: "three at once",
			script: long,
			sendAt: [1_500, 1_510, 1_700],
		});
		expect(left).toEqual([]);
		for (const { seconds } of reads) expect(seconds).toBeLessThan(3);
	}, 90_000);

	it("during a command: the hook has it, once", async () => {
		const { reads, calls } = await once({
			moment: "during a 4 s command",
			script: (call) => (call === 1 ? { command: "sleep 4" } : { words: 1 }),
			sendAt: [1_500],
		});
		expect(reads[0]?.seconds).toBeLessThan(5);
		expect(calls).toHaveLength(2);
	}, 90_000);

	it("during a command that fails", async () => {
		const { reads } = await once({
			moment: "during a command that fails",
			script: (call) =>
				call === 1
					? { command: "sleep 4; exit 3" }
					: { words: call === 2 ? 40 : 1 },
			sendAt: [1_500],
		});
		expect(reads[0]?.seconds).toBeLessThan(5);
	}, 90_000);

	// The answer takes 1.5 s: messages just before, at and just after its end,
	// with a quick and a slow edge, where the hooks and the stream both ask.
	for (const answerMs of [20, 400])
		it(`as the answer ends (the edge answers in ${answerMs} ms)`, async () => {
			for (const at of [1_100, 1_300, 1_400, 1_500, 1_600, 1_700, 1_900])
				await once({
					moment: `sent ${at} ms into a 1500 ms answer, edge ${answerMs} ms`,
					script: (call) => ({ words: call === 1 ? 6 : 1 }),
					sendAt: [at],
					answerMs,
				});
		}, 240_000);

	it("nothing sent: one result, and it ends by itself", async () => {
		const { calls } = await once({
			moment: "nothing sent",
			script: () => ({ words: 3 }),
			sendAt: [],
		});
		expect(calls).toHaveLength(1);
	}, 90_000);
});
