import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import type { SessionItem } from "#/domain/session-item";
import {
	runClaudeCodeOnComputer,
	startClaudeAhead,
	stop,
} from "./device-claude-code";
import { createLocalClaudeBackground } from "./local-claude-background";
import { createKeptClaudes } from "./local-claude-kept";

/**
 * The person's real `claude` with a stand-in for the model (no account, no
 * usage): run by hand with YTIMESY_REAL_CLAUDE=<path>. The person's tool
 * servers are one that takes 3 s and one that never answers.
 */
const bin = process.env.YTIMESY_REAL_CLAUDE;
const CHAT = "22222222-2222-4222-8222-222222222222";

const serve = (handler: http.RequestListener) =>
	new Promise<string>((resolve) => {
		const server = http.createServer(handler).listen(0, "127.0.0.1", () => {
			server.unref();
			resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
		});
	});
const bodyOf = async (request: http.IncomingMessage) => {
	let body = "";
	for await (const chunk of request) body += chunk;
	return body;
};

it.skipIf(!bin)(
	"the real CLI answers from one process, and is ready when it was started ahead",
	async () => {
		const root = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-cc-real-")),
		);
		const folder = path.join(root, "repo");
		fs.mkdirSync(folder);
		const git = (...args: string[]) =>
			execFileSync("git", args, { cwd: folder, stdio: "ignore" });
		git("init", "-q", "-b", "main");
		git("config", "user.email", "t@example.com");
		git("config", "user.name", "t");
		git("commit", "-q", "--allow-empty", "-m", "init");
		const asked: { at: number; text: string; tools: string }[] = [];
		const model = await serve(async (request, response) => {
			const body = await bodyOf(request);
			if (!/\/v1\/messages(\?|$)/.test(request.url ?? "")) {
				response.writeHead(404).end("{}");
				return;
			}
			const { messages, stream, system } = JSON.parse(body);
			if (!stream) {
				response.writeHead(400).end("{}");
				return;
			}
			asked.push({
				at: Date.now(),
				text: JSON.stringify(messages),
				tools: JSON.stringify([system, messages]),
			});
			response.writeHead(200, { "content-type": "text/event-stream" });
			for (const event of [
				{
					type: "message_start",
					message: {
						id: `msg_${asked.length}`,
						type: "message",
						role: "assistant",
						model: "claude-sonnet-5-6",
						content: [],
						usage: { input_tokens: 100, output_tokens: 1 },
					},
				},
				{
					type: "content_block_start",
					index: 0,
					content_block: { type: "text", text: "" },
				},
				{
					type: "content_block_delta",
					index: 0,
					delta: { type: "text_delta", text: "ok" },
				},
				{ type: "content_block_stop", index: 0 },
				{
					type: "message_delta",
					delta: { stop_reason: "end_turn" },
					usage: { output_tokens: 7 },
				},
				{ type: "message_stop" },
			])
				response.write(
					`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
				);
			response.end();
		});
		const slow = await serve(async (request, response) => {
			const call = JSON.parse((await bodyOf(request)) || "{}");
			if (call.id === undefined) {
				response.writeHead(202).end();
				return;
			}
			if (call.method === "initialize") await delay(3_000);
			const result =
				call.method === "initialize"
					? {
							protocolVersion: call.params.protocolVersion,
							capabilities: { tools: {} },
							serverInfo: { name: "slow", version: "1" },
						}
					: { tools: [] };
			response.writeHead(200, { "content-type": "application/json" });
			response.end(JSON.stringify({ jsonrpc: "2.0", id: call.id, result }));
		});
		const dead = await serve(() => undefined);
		const configure = (servers: Record<string, string>) =>
			fs.writeFileSync(
				path.join(root, "config", ".claude.json"),
				JSON.stringify({
					hasCompletedOnboarding: true,
					mcpServers: Object.fromEntries(
						Object.entries(servers).map(([name, url]) => [
							name,
							{ type: "http", url: `${url}/mcp` },
						]),
					),
				}),
			);
		fs.mkdirSync(path.join(root, "config"));
		configure({ slow });
		const background = createLocalClaudeBackground({ end: stop });
		const kept = createKeptClaudes({
			background,
			end: stop,
			reviveMs: 2_000,
		});
		const env = {
			PATH: process.env.PATH,
			HOME: root,
			TMPDIR: process.env.TMPDIR,
			CLAUDE_CONFIG_DIR: path.join(root, "config"),
			YTIMESY_STATE_DIR: path.join(root, "state"),
			ANTHROPIC_BASE_URL: model,
			ANTHROPIC_API_KEY: "sk-none",
			DISABLE_AUTOUPDATER: "1",
		} as NodeJS.ProcessEnv;
		const shared = {
			allowed: () => true,
			bin: bin as string,
			env,
			background,
			memoryDir: path.join(root, "memory"),
		};
		let turns = 0;
		const send = async (text: string, keep = true) => {
			const id = `turn-${++turns}`;
			let items: SessionItem[] = [];
			const at = Date.now();
			const outcome = await runClaudeCodeOnComputer(
				{
					turn: { id, session_id: CHAT, model_id: "claude-sonnet-5-6" },
					history: async () => ({
						items: [{ kind: "userMessage", id: `u-${id}`, text }],
						messages: [{ role: "user", content: text }],
					}),
					port: async () => ({ folder }),
					renew: async () => "ok",
					wasStopped: () => false,
					publishProgress: () => undefined,
					queuedSends: null,
					finalize: async (state: string, next: SessionItem[]) => {
						items = next;
						return state;
					},
				} as never,
				{
					...shared,
					reach: { probe: async () => true },
					...(keep ? { kept } : {}),
				},
			);
			expect(outcome).toBe("completed");
			expect(items.find((item) => item.kind === "userMessage")).toMatchObject({
				apiUsage: { outputTokens: 7 },
			});
			const request = asked.find((one) => one.text.includes(text));
			expect(request?.tools).toContain("mcp__ytimesy__");
			return (request?.at ?? 0) - at;
		};
		const times: Record<string, number> = {};
		try {
			times.before = await send("alpha", false);
			times.beforeAgain = await send("bravo", false);
			times.first = await send("charlie");
			times.second = await send("delta");
			await delay(4_000);
			times.afterAPause = await send("echo");
			kept.end(CHAT);
			expect(
				await startClaudeAhead(
					CHAT,
					{ model: "claude-sonnet-5-6" },
					{ ...shared, kept },
				),
			).toBe(true);
			const requests = asked.length;
			await delay(4_500);
			expect(asked.length).toBe(requests);
			times.startedAhead = await send("foxtrot");
			// A server that never answers: given up on, and ytimesy's own tools are there.
			configure({ slow, dead });
			times.deadServer = await send("golf");
			times.deadServerNext = await send("hotel");
			// While it tries that server again it reads nothing: the message waits for
			// that, and is not sent to another process.
			await delay(3_000);
			const running = kept.count();
			times.whileItTriesAgain = await send("india");
			expect(running).toBe(1);
			process.stderr.write(`${JSON.stringify(times)}\n`);
			expect(times.second).toBeLessThan(1_500);
			expect(times.afterAPause).toBeLessThan(1_500);
			expect(times.startedAhead).toBeLessThan(1_500);
			expect(times.deadServer).toBeLessThan(13_000);
			expect(times.deadServerNext).toBeLessThan(1_500);
			expect(times.whileItTriesAgain).toBeLessThan(11_000);
		} finally {
			kept.endAll();
			background.stopAll();
			await delay(1_000);
			fs.rmSync(root, { recursive: true, force: true });
		}
	},
	120_000,
);
