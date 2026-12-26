import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { UserMessageItem } from "#/domain/session-item";
import { runClaudeCodeOnComputer, stop } from "./device-claude-code";
import { createLocalClaudeBackground } from "./local-claude-background";

// The real Claude Code against a scripted model on this machine: no login, no
// cost, its own home folder. YTIMESY_REAL_CLAUDE=<path to the CLI> runs it. It
// prints, for each moment a message is sent to the running turn, how long the
// model took to read it.
const BIN = process.env.YTIMESY_REAL_CLAUDE;
const CHAT = "00000000-0000-4000-8000-0000000000aa";
const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

type Call = { at: number; said: string };
type Reply = { command: string } | { words: number };

/** A model that answers each call of the main loop with the next scripted reply. */
async function model(script: (call: number, said: string) => Reply) {
	const calls: Call[] = [];
	const server = createServer((request, response) => {
		let body = "";
		request.on("data", (chunk) => {
			body += chunk;
		});
		request.on("end", () => void answer(body, response));
	});
	const answer = async (body: string, response: ServerResponse) => {
		let asked: { tools?: { name: string }[]; messages?: unknown };
		try {
			asked = JSON.parse(body);
		} catch {
			asked = {};
		}
		const said = JSON.stringify(asked.messages ?? "");
		const main = asked.tools?.some((tool) => tool.name === "Bash");
		if (main) calls.push({ at: Date.now(), said });
		const reply = main ? script(calls.length, said) : { words: 1 };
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
				usage: { input_tokens: 1, output_tokens: 1 },
			},
		});
		const tool = "command" in reply;
		send("content_block_start", {
			index: 0,
			content_block: tool
				? {
						type: "tool_use",
						id: `toolu_${calls.length}`,
						name: "Bash",
						input: {},
					}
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
					delta: { type: "text_delta", text: `word${word} ` },
				});
				if (reply.words > 1) await wait(250);
			}
		send("content_block_stop", { index: 0 });
		send("message_delta", {
			delta: {
				stop_reason: tool ? "tool_use" : "end_turn",
				stop_sequence: null,
			},
			usage: { output_tokens: 1 },
		});
		send("message_stop", {});
		response.end();
	};
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	cleanups.push(() => {
		server.closeAllConnections();
		server.close();
	});
	return {
		calls,
		url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
	};
}

async function turn(url: string) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-steer-"));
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
	let waiting: { item: UserMessageItem; text: string }[] = [];
	let told = () => {};
	const shown: string[] = [];
	const background = createLocalClaudeBackground({
		end: stop,
		stateFile: path.join(root, "background.json"),
		closed: () => undefined,
		onPids: () => undefined,
	});
	cleanups.push(() => background.stopAll());
	const outcome = runClaudeCodeOnComputer(
		{
			turn: { id: "turn-1", session_id: CHAT, model_id: "sonnet" },
			history: async () => ({
				items: [{ kind: "userMessage", id: "u-1", text: "first task" }],
				messages: [{ role: "user", content: "first task" }],
			}),
			port: async () => ({ folder }),
			renew: async () => "ok",
			wasStopped: () => false,
			publishProgress: () => undefined,
			queuedSends: {
				released: () => waiting,
				taken: (id: string) => {
					waiting = waiting.filter(({ item }) => item.id !== id);
				},
				onRelease: (listener: () => void) => {
					told = listener;
					return () => undefined;
				},
			},
			finalize: async (
				state: string,
				items: {
					kind: string;
					text?: string;
					id: string;
					message?: string;
				}[],
			) => {
				for (const item of items)
					shown.push(
						item.kind === "dynamicToolCall"
							? "(command)"
							: `${item.kind}: ${item.text ?? item.message ?? ""}`,
					);
				return state;
			},
		} as never,
		{
			allowed: () => true,
			bin: BIN as string,
			pollMs: 200,
			background,
			env: {
				PATH: process.env.PATH,
				TMPDIR: process.env.TMPDIR,
				HOME: root,
				CLAUDE_CONFIG_DIR: path.join(root, ".claude"),
				ANTHROPIC_BASE_URL: url,
				ANTHROPIC_API_KEY: "sk-ant-not-a-key",
				CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
				YTIMESY_STATE_DIR: path.join(root, "state"),
			},
		},
	);
	return {
		outcome,
		shown,
		left: () => waiting.map(({ text }) => text),
		send(text: string) {
			waiting = [
				...waiting,
				{
					item: {
						kind: "userMessage",
						id: `sent-${text}`,
						text,
					} as unknown as UserMessageItem,
					text,
				},
			];
			told();
			return Date.now();
		},
	};
}

async function firstCall(calls: Call[]) {
	const end = Date.now() + 40_000;
	while (!calls.length) {
		if (Date.now() > end) throw new Error("Claude Code never asked the model.");
		await wait(20);
	}
	await wait(1_500);
}

describe.skipIf(!BIN)("the real Claude Code reads a message sent now", () => {
	const moments: [string, (call: number, said: string) => Reply, number][] = [
		[
			"while it writes an answer",
			(call) => ({ words: call === 1 ? 40 : 1 }),
			1,
		],
		[
			"during a 5 s command",
			(call) => (call === 1 ? { command: "sleep 5" } : { words: 1 }),
			5,
		],
		[
			"during the first of six 3 s commands",
			(call, said) =>
				call <= 6 && !said.includes("PELICAN-1")
					? { command: "sleep 3" }
					: { words: 1 },
			3,
		],
		...(process.env.YTIMESY_REAL_CLAUDE_LONG
			? [
					[
						"during a 60 s command",
						(call: number) =>
							call === 1 ? { command: "sleep 60" } : { words: 1 },
						61,
					] as [string, (call: number) => Reply, number],
				]
			: []),
	];
	for (const [moment, script, bound] of moments)
		it(moment, async () => {
			const { calls, url } = await model(script);
			const run = await turn(url);
			await firstCall(calls);
			const sentAt = run.send("PELICAN-1");
			if (moment.includes("six")) {
				run.send("PELICAN-2");
				run.send("PELICAN-3");
			}
			expect(await run.outcome, run.shown.join("\n")).toBe("completed");
			const read = calls.find((call) => call.said.includes("PELICAN-1"));
			const seconds = ((read?.at ?? 0) - sentAt) / 1000;
			console.info(
				`STEER Claude Code | ${moment} | ${seconds.toFixed(2)} s | same turn | calls ${calls.length}\n${run.shown.join("\n")}`,
			);
			expect(read?.said).toContain("first task");
			expect(seconds).toBeGreaterThan(0);
			expect(seconds).toBeLessThan(bound + 0.5);
			expect(run.left(), "nothing left waiting").toEqual([]);
			if (moment.includes("six")) {
				expect(read?.said).toMatch(/PELICAN-1.*PELICAN-2.*PELICAN-3/s);
				expect(
					run.shown.filter((line) => line.startsWith("userMessage: PELICAN")),
				).toEqual([
					"userMessage: PELICAN-1",
					"userMessage: PELICAN-2",
					"userMessage: PELICAN-3",
				]);
			}
		}, 120_000);

	it("three at once while it writes: all read, in order, once", async () => {
		const { calls, url } = await model((call) => ({
			words: call === 1 ? 40 : 1,
		}));
		const run = await turn(url);
		await firstCall(calls);
		const sentAt = run.send("PELICAN-1");
		run.send("PELICAN-2");
		run.send("PELICAN-3");
		expect(await run.outcome, run.shown.join("\n")).toBe("completed");
		const read = calls.find((call) => call.said.includes("PELICAN-3"));
		console.info(
			`STEER Claude Code | three at once while it writes | ${(((read?.at ?? 0) - sentAt) / 1000).toFixed(2)} s | same turn | calls ${calls.length}\n${run.shown.join("\n")}`,
		);
		expect(read?.said).toMatch(/PELICAN-1.*PELICAN-2.*PELICAN-3/s);
		expect(run.left()).toEqual([]);
		expect(
			run.shown.filter((line) => line.startsWith("userMessage: PELICAN")),
		).toHaveLength(3);
	}, 120_000);
});
