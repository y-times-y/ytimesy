#!/usr/bin/env node
// A fake ACP agent for tests (Agent Client Protocol v1, JSON-RPC over stdio,
// one JSON message per line). It is not any vendor's agent: no network, no
// login, no files outside what the client asks it to write. What a prompt
// does is picked by a word in it:
//
//   (none)      thought, streamed message chunks, a read tool call, a plan
//   write       a file written through the client's fs/write_text_file
//   run         a command run through the client's terminal
//   permission  a permission request for an edit inside the project
//   outside     a permission request for a file outside the project
//   outside-fs  fs/read_text_file for a file outside the project
//   slow        a message every 100 ms until it is cancelled
//   hang        no answer at all
//   crash       exits with code 3 in the middle of the turn
//   commit      commits with its own git identity (to test attribution)
//
// Flags (before the agent's own arguments): --log=<file> (every message it
// got, as JSON lines), --auth=none|cached|terminal (what a sign-in needs),
// --models=a,b,c (model config option), --resume (session/resume),
// --load (session/load), --mcp-http (advertise http MCP),
// --silent-initialize (never answers initialize).
import { appendFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";

const flags = Object.fromEntries(
	process.argv
		.slice(2)
		.filter((arg) => arg.startsWith("--"))
		.map((arg) => {
			const [key, ...rest] = arg.slice(2).split("=");
			return [key, rest.length ? rest.join("=") : "1"];
		}),
);
const auth = flags.auth ?? "none";
const modelIds = (flags.models ?? "fake-fast,fake-smart").split(",");
let signedIn = auth === "none";
let currentModel = modelIds[0];
const sessions = new Set();

const log = (entry) => {
	if (flags.log) appendFileSync(flags.log, `${JSON.stringify(entry)}\n`);
};
const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const reply = (id, result) => write({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) =>
	write({ jsonrpc: "2.0", id, error: { code, message } });
const notify = (method, params) => write({ jsonrpc: "2.0", method, params });
const update = (sessionId, body) =>
	notify("session/update", { sessionId, update: body });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let nextClientId = 1000;
const pending = new Map();
const ask = (method, params) =>
	new Promise((resolve, reject) => {
		const id = nextClientId++;
		pending.set(id, { resolve, reject });
		write({ jsonrpc: "2.0", id, method, params });
	});

const configOptions = () => [
	{
		id: "model",
		name: "Model",
		category: "model",
		type: "select",
		currentValue: currentModel,
		options: modelIds.map((value) => ({ value, name: `Fake ${value}` })),
	},
];

const cancelled = new Set();

async function runPrompt(id, params) {
	const { sessionId } = params;
	const text = (params.prompt ?? [])
		.map((block) => (block.type === "text" ? block.text : ""))
		.join("\n");
	const has = (word) => new RegExp(`(^|\\s)${word}($|\\s)`).test(text);
	log({ in: "prompt", text, sessionId });
	const stop = (stopReason) => reply(id, { stopReason });
	update(sessionId, {
		sessionUpdate: "agent_thought_chunk",
		content: { type: "text", text: "Thinking about it." },
	});
	if (has("crash")) {
		await sleep(50);
		process.exit(3);
	}
	if (has("hang")) return;
	if (has("slow")) {
		for (let n = 0; n < 300 && !cancelled.has(sessionId); n++) {
			update(sessionId, {
				sessionUpdate: "agent_message_chunk",
				content: { type: "text", text: `tick ${n} ` },
			});
			await sleep(100);
		}
		return stop(cancelled.has(sessionId) ? "cancelled" : "end_turn");
	}
	const cwd = params.cwd ?? sessions.cwd;
	update(sessionId, {
		sessionUpdate: "agent_message_chunk",
		content: { type: "text", text: "Hello " },
	});
	update(sessionId, {
		sessionUpdate: "agent_message_chunk",
		content: { type: "text", text: "from the fake agent." },
	});
	update(sessionId, {
		sessionUpdate: "tool_call",
		toolCallId: "call-read",
		title: "Read README.md",
		kind: "read",
		status: "pending",
		locations: [{ path: `${cwd}/README.md` }],
		rawInput: { path: `${cwd}/README.md` },
	});
	update(sessionId, {
		sessionUpdate: "tool_call_update",
		toolCallId: "call-read",
		status: "completed",
		content: [{ type: "content", content: { type: "text", text: "# app" } }],
	});
	update(sessionId, {
		sessionUpdate: "plan",
		entries: [
			{ content: "Read the readme", priority: "high", status: "completed" },
			{ content: "Say hello", priority: "medium", status: "in_progress" },
		],
	});
	update(sessionId, {
		sessionUpdate: "usage_update",
		used: 1234,
		size: 200000,
	});

	if (has("write")) {
		const file = `${cwd}/fake-acp.txt`;
		update(sessionId, {
			sessionUpdate: "tool_call",
			toolCallId: "call-write",
			title: "Write fake-acp.txt",
			kind: "edit",
			status: "in_progress",
			locations: [{ path: file }],
			content: [{ type: "diff", path: file, oldText: null, newText: "hi\n" }],
		});
		try {
			await ask("fs/write_text_file", {
				sessionId,
				path: file,
				content: "hi\n",
			});
			update(sessionId, {
				sessionUpdate: "tool_call_update",
				toolCallId: "call-write",
				status: "completed",
			});
		} catch (error) {
			update(sessionId, {
				sessionUpdate: "tool_call_update",
				toolCallId: "call-write",
				status: "failed",
				content: [
					{ type: "content", content: { type: "text", text: error.message } },
				],
			});
		}
	}
	if (has("outside-fs")) {
		update(sessionId, {
			sessionUpdate: "tool_call",
			toolCallId: "call-out",
			title: "Read /etc/hosts",
			kind: "read",
			status: "in_progress",
		});
		try {
			await ask("fs/read_text_file", { sessionId, path: "/etc/hosts" });
			update(sessionId, {
				sessionUpdate: "tool_call_update",
				toolCallId: "call-out",
				status: "completed",
			});
		} catch (error) {
			log({ out: "outside-fs-refused", message: error.message });
			update(sessionId, {
				sessionUpdate: "tool_call_update",
				toolCallId: "call-out",
				status: "failed",
				content: [
					{ type: "content", content: { type: "text", text: error.message } },
				],
			});
		}
	}
	if (has("run")) {
		update(sessionId, {
			sessionUpdate: "tool_call",
			toolCallId: "call-run",
			title: "echo from-terminal",
			kind: "execute",
			status: "in_progress",
			rawInput: { command: "echo from-terminal" },
		});
		try {
			const { terminalId } = await ask("terminal/create", {
				sessionId,
				command: "echo",
				args: ["from-terminal"],
				cwd,
			});
			const exit = await ask("terminal/wait_for_exit", {
				sessionId,
				terminalId,
			});
			const output = await ask("terminal/output", { sessionId, terminalId });
			await ask("terminal/release", { sessionId, terminalId });
			log({ out: "terminal", exit, output });
			update(sessionId, {
				sessionUpdate: "tool_call_update",
				toolCallId: "call-run",
				status: "completed",
				content: [
					{ type: "content", content: { type: "text", text: output.output } },
				],
			});
		} catch (error) {
			update(sessionId, {
				sessionUpdate: "tool_call_update",
				toolCallId: "call-run",
				status: "failed",
				content: [
					{ type: "content", content: { type: "text", text: error.message } },
				],
			});
		}
	}
	if (has("permission") || has("outside")) {
		const file = has("outside") ? "/etc/hosts" : `${cwd}/src/edited.txt`;
		const answer = await ask("session/request_permission", {
			sessionId,
			toolCall: {
				toolCallId: "call-perm",
				title: `Edit ${file}`,
				kind: "edit",
				locations: [{ path: file }],
			},
			options: [
				{ optionId: "allow-once", name: "Allow", kind: "allow_once" },
				{
					optionId: "allow-always",
					name: "Always allow",
					kind: "allow_always",
				},
				{ optionId: "reject-once", name: "Reject", kind: "reject_once" },
			],
		});
		log({ out: "permission-answer", file, answer });
		update(sessionId, {
			sessionUpdate: "agent_message_chunk",
			content: {
				type: "text",
				text: `\nPermission ${answer.outcome?.optionId ?? answer.outcome?.outcome}.`,
			},
		});
	}
	if (has("commit")) {
		const { execFileSync } = await import("node:child_process");
		try {
			execFileSync("git", ["add", "-A"], { cwd });
			execFileSync(
				"git",
				[
					"-c",
					"user.name=Fake Agent",
					"-c",
					"user.email=fake@example.com",
					"commit",
					"-q",
					"-m",
					"fake agent commit",
				],
				{ cwd },
			);
		} catch (error) {
			log({
				out: "commit-failed",
				message: String(error.message).slice(0, 200),
			});
		}
	}
	update(sessionId, {
		sessionUpdate: "agent_message_chunk",
		content: { type: "text", text: "\nDone." },
	});
	stop(cancelled.has(sessionId) ? "cancelled" : "end_turn");
}

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
	if (!line.trim()) return;
	const message = JSON.parse(line);
	log({ in: message.method ?? "response", message });
	if (message.method === undefined) {
		const waiting = pending.get(message.id);
		if (!waiting) return;
		pending.delete(message.id);
		if (message.error) waiting.reject(new Error(message.error.message));
		else waiting.resolve(message.result);
		return;
	}
	const { id, method, params } = message;
	switch (method) {
		case "initialize":
			if (flags["silent-initialize"]) return;
			log({
				out: "env-names",
				names: Object.keys(process.env).sort(),
				cwd: process.cwd(),
			});
			return reply(id, {
				protocolVersion: 1,
				agentInfo: { name: "fake-acp-agent", version: "0.0.1" },
				agentCapabilities: {
					loadSession: Boolean(flags.load),
					sessionCapabilities: flags.resume ? { resume: {} } : {},
					mcpCapabilities: { http: Boolean(flags["mcp-http"]), sse: false },
				},
				authMethods:
					auth === "cached"
						? [{ id: "cached_token", name: "Cached login" }]
						: auth === "terminal"
							? [
									{
										id: "terminal-login",
										name: "Sign in in a terminal",
										type: "terminal",
										args: ["--login"],
									},
								]
							: [],
			});
		case "authenticate":
			if (
				params.methodId === "cached_token" &&
				existsSync(flags.cached ?? "")
			) {
				signedIn = true;
				return reply(id, {});
			}
			return fail(id, -32000, "Authentication required");
		case "session/new":
			if (!signedIn) return fail(id, -32000, "Authentication required");
			sessions.add("fake-session-1");
			sessions.cwd = params.cwd;
			return reply(id, {
				sessionId: "fake-session-1",
				configOptions: configOptions(),
			});
		case "session/resume":
		case "session/load":
			if (!signedIn) return fail(id, -32000, "Authentication required");
			if (params.sessionId !== "fake-session-1")
				return fail(id, -32002, "Session not found");
			sessions.cwd = params.cwd;
			if (method === "session/load")
				update(params.sessionId, {
					sessionUpdate: "agent_message_chunk",
					content: { type: "text", text: "REPLAYED HISTORY" },
				});
			return reply(id, { configOptions: configOptions() });
		case "session/set_config_option":
			if (params.configId === "model") currentModel = params.value;
			return reply(id, { configOptions: configOptions() });
		case "session/prompt":
			return void runPrompt(id, { ...params, cwd: sessions.cwd });
		case "session/cancel":
			cancelled.add(params.sessionId);
			return;
		default:
			if (id !== undefined)
				return fail(id, -32601, `Method not found: ${method}`);
	}
});
lines.on("close", () => process.exit(0));
