import { randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { asSchema, type ToolSet } from "ai";
import { CLAUDE_CODE_MCP_SERVER } from "#/domain/claude-code-stream";
import type { LocalBrowserPort } from "#/domain/local-browser";
import { localBrowserTools } from "../services/local-browser-tools";
import { debugStep } from "./debug-trace";

/**
 * The built-in browser for a local Claude Code chat (docs/local-execution.md).
 * The user's own `claude` CLI runs the turn, so the browser reaches it as an
 * MCP server named like the cloud route's (`ytimesy`, tools
 * mcp__ytimesy__browser_*), with the same tools as an API-model chat
 * (local-browser-tools.ts). It listens on this computer only, for one turn,
 * and answers only requests that carry the turn's random token and a loopback
 * Host (no DNS rebinding from a page).
 */

const PROTOCOL_VERSION = "2025-06-18";
const MAX_BODY = 256 * 1024;
/** No tool call may leave the CLI waiting longer than this: the layers below answer sooner, this is the backstop. */
const CALL_TIMEOUT_MS = 90_000;

/** Where the CLI's PostToolUse hook posts after its own file edits. */
const POST_TOOL_HOOK_PATH = "/hook/post-tool";
/** The self-check may take a moment on a busy page. */
const POST_TOOL_HOOK_TIMEOUT_S = 120;

const errorResult = (text: string) => ({
	content: [{ type: "text", text }],
	isError: true,
});

type JsonRpc = { id?: unknown; method?: string; params?: unknown };

/** A tool's schema may be Zod or plain JSON (app_customize, plugin tools): asSchema reads both. */
export async function toolList(tools: ToolSet) {
	return Promise.all(
		Object.entries(tools).map(async ([name, definition]) => ({
			name,
			description: String(definition.description ?? ""),
			inputSchema: await asSchema(definition.inputSchema).jsonSchema,
		})),
	);
}

/** The arguments as the tool's schema reads them; a plain JSON schema has no validator of its own. */
async function parsedInput(definition: ToolSet[string], args: unknown) {
	const checked = await asSchema(definition.inputSchema).validate?.(args);
	if (!checked) return args;
	if (!checked.success) throw checked.error;
	return checked.value;
}

/** What a finished tool call looked like, for the chat's items. */
export type LoopbackToolCall = {
	readonly id: string;
	readonly name: string;
	readonly input: unknown;
	readonly output: unknown;
	readonly failed: boolean;
	/** "start" when the call begins (no output yet), "end" when it settles. */
	readonly phase: "start" | "end";
};

type ToolContent = { type: string; [key: string]: unknown };

/** A tool's own model-facing shape (its `toModelOutput`) as MCP content. */
function modelContent(
	value: unknown,
): { content: ToolContent[]; isError?: boolean } | null {
	const shape = value as { type?: string; value?: unknown } | null;
	if (!shape || typeof shape !== "object") return null;
	if (shape.type === "text" || shape.type === "error-text")
		return {
			content: [{ type: "text", text: String(shape.value ?? "") }],
			...(shape.type === "error-text" ? { isError: true } : {}),
		};
	if (shape.type === "json" || shape.type === "error-json")
		return {
			content: [{ type: "text", text: JSON.stringify(shape.value ?? null) }],
			...(shape.type === "error-json" ? { isError: true } : {}),
		};
	if (shape.type === "content" && Array.isArray(shape.value))
		return {
			content: shape.value.flatMap((part): ToolContent[] => {
				const row = part as {
					type?: string;
					text?: string;
					mediaType?: string;
					data?: { data?: string } | string;
				};
				if (row.type === "text")
					return [{ type: "text", text: String(row.text ?? "") }];
				const data = typeof row.data === "string" ? row.data : row.data?.data;
				if (row.type === "file" && row.mediaType?.startsWith("image/") && data)
					return [{ type: "image", data, mimeType: row.mediaType }];
				return [];
			}),
		};
	return null;
}

async function callTool(
	tools: ToolSet,
	name: string,
	args: unknown,
	onCall?: (call: LoopbackToolCall) => void,
): Promise<{ content: unknown[]; isError?: boolean }> {
	const definition = tools[name];
	if (!definition?.execute)
		return {
			content: [{ type: "text", text: "Unknown tool." }],
			isError: true,
		};
	const id = `mcp-${randomBytes(6).toString("hex")}`;
	let input: unknown = args ?? {};
	try {
		const parsed = await parsedInput(definition, args ?? {});
		input = parsed;
		onCall?.({
			id,
			name,
			input,
			output: undefined,
			failed: false,
			phase: "start",
		});
		const output = await definition.execute(
			parsed as never,
			{ toolCallId: id, messages: [], context: {} } as never,
		);
		const value = output as { base64?: unknown };
		if (name === "browser_screenshot" && typeof value?.base64 === "string") {
			// The chat's item for the call ends too (the picture itself is not kept in it).
			onCall?.({
				id,
				name,
				input,
				output: { screenshot: true },
				failed: false,
				phase: "end",
			});
			return {
				content: [{ type: "image", data: value.base64, mimeType: "image/png" }],
			};
		}
		// A picture's bytes stay out of the chat's item (look: the text and how many).
		const pictures = (output as { images?: unknown } | null)?.images;
		onCall?.({
			id,
			name,
			input,
			output: Array.isArray(pictures)
				? {
						...(output as object),
						images: pictures.map((picture) => ({
							label: (picture as { label?: unknown })?.label,
						})),
					}
				: output,
			failed: false,
			phase: "end",
		});
		const shaped = definition.toModelOutput
			? modelContent(
					await definition.toModelOutput({
						toolCallId: id,
						input: parsed,
						output,
					} as never),
				)
			: null;
		if (shaped) return shaped;
		return {
			content: [{ type: "text", text: JSON.stringify(output ?? null) }],
		};
	} catch (error) {
		const message = error instanceof Error ? error.message : "The tool failed.";
		onCall?.({ id, name, input, output: message, failed: true, phase: "end" });
		return {
			content: [{ type: "text", text: message }],
			isError: true,
		};
	}
}

export type LocalBrowserMcp = {
	/** `--mcp-config` value: a private file naming this server and its token. */
	readonly configFile: string;
	/** `--settings` value with the PostToolUse hook: only when the server was given `afterTool`. */
	readonly settingsFile?: string;
	/** The tool names as Claude Code calls them. */
	readonly toolNames: readonly string[];
	/** The CLI goes on with another turn: its calls reach that turn's tools from now on. */
	serve(turn: LoopbackTurn): void;
	/** Between turns: the tools stay listed, and a call finds no turn to act for. */
	rest(): void;
	close(): Promise<void>;
};

/** What one turn answers the CLI's calls with. */
export type LoopbackTurn = {
	readonly tools: ToolSet;
	/** Hears each call that ran, to show it in the chat. */
	readonly onCall?: (call: LoopbackToolCall) => void;
	/** Tools whose answer waits for the person: never given up on. */
	readonly untimed?: readonly string[];
};

/** The built-in browser's tools for one turn. */
export const browserToolsForClaude = (
	browser: LocalBrowserPort,
	signal: AbortSignal = new AbortController().signal,
): ToolSet =>
	localBrowserTools({
		browser,
		readOnly: false,
		signal,
		once: (_id, run) => run(),
	});

export async function startLocalBrowserMcp(input: {
	/** The built-in browser; absent when this turn only offers `extraTools`. */
	browser?: LocalBrowserPort;
	/** More tools for the CLI on the same server (the canvas). */
	extraTools?: ToolSet;
	/** Hears each call that ran, to show it in the chat. */
	onCall?: (call: LoopbackToolCall) => void;
	signal?: AbortSignal;
	/** Where the config file goes (default: the OS temp folder). */
	directory?: string;
	/** How long a tool call may stay unanswered before it fails (default 90 s). */
	callTimeoutMs?: number;
	/** Tools whose answer waits for the person (the Mac's own question): never given up on. */
	untimed?: readonly string[];
	/** Asked after the CLI's own file edit (its PostToolUse hook): a note goes to the model as context. */
	afterTool?: (tool: string) => Promise<string | null>;
}): Promise<LocalBrowserMcp> {
	return startLoopbackMcp({
		...(input.afterTool ? { afterTool: input.afterTool } : {}),
		...(input.callTimeoutMs ? { callTimeoutMs: input.callTimeoutMs } : {}),
		...(input.untimed ? { untimed: input.untimed } : {}),
		tools: {
			...(input.browser
				? browserToolsForClaude(input.browser, input.signal)
				: {}),
			...input.extraTools,
		},
		filePrefix: "ytimesy-browser-mcp",
		...(input.onCall ? { onCall: input.onCall } : {}),
		...(input.directory ? { directory: input.directory } : {}),
	});
}

/**
 * The loopback MCP server for one turn over any tool set: the browser's, or
 * Y²'s on a computer (device-claude-y-squared.ts). `onCall` hears each call
 * that ran, to show it in the chat.
 */
export async function startLoopbackMcp(input: {
	tools: ToolSet;
	filePrefix: string;
	directory?: string;
	onCall?: (call: LoopbackToolCall) => void;
	callTimeoutMs?: number;
	untimed?: readonly string[];
	afterTool?: (tool: string) => Promise<string | null>;
	/** The list to give before a turn's own tools are here (a CLI started ahead). */
	listed?: readonly unknown[];
}): Promise<LocalBrowserMcp> {
	const token = randomBytes(24).toString("base64url");
	/** Calls in flight, by request id: each can be answered early (timeout, cancel, end of turn). */
	const pending = new Map<unknown, (result: unknown) => void>();
	let turn: LoopbackTurn = input;
	let listed = input.listed;
	let resting = false;
	const authorized = (request: http.IncomingMessage) => {
		const host = (request.headers.host ?? "").replace(/:\d+$/, "");
		if (!["127.0.0.1", "localhost", "[::1]"].includes(host)) return false;
		const given = Buffer.from(
			(request.headers.authorization ?? "").replace(/^Bearer /, ""),
		);
		const wanted = Buffer.from(token);
		return given.length === wanted.length && timingSafeEqual(given, wanted);
	};
	const server = http.createServer((request, response) => {
		const reply = (status: number, body?: unknown) => {
			response.writeHead(status, { "content-type": "application/json" });
			response.end(body === undefined ? undefined : JSON.stringify(body));
		};
		const postTool = input.afterTool && request.url === POST_TOOL_HOOK_PATH;
		if (!authorized(request) || (request.url !== "/mcp" && !postTool))
			return reply(403);
		if (request.method !== "POST") return reply(405);
		let body = "";
		let tooLarge = false;
		request.on("data", (chunk: Buffer) => {
			body += chunk.toString("utf8");
			if (body.length > MAX_BODY) {
				tooLarge = true;
				request.destroy();
			}
		});
		request.on("end", () => {
			if (tooLarge) return;
			if (postTool && input.afterTool) {
				let name = "";
				try {
					name = String(
						(JSON.parse(body) as { tool_name?: unknown }).tool_name ?? "",
					).toLowerCase();
				} catch {
					// No name: the guard decides on its own.
				}
				void input.afterTool(name).then(
					(note) =>
						reply(
							200,
							note
								? {
										hookSpecificOutput: {
											hookEventName: "PostToolUse",
											additionalContext: note,
										},
									}
								: {},
						),
					() => reply(200, {}),
				);
				return;
			}
			let message: JsonRpc;
			try {
				message = JSON.parse(body) as JsonRpc;
			} catch {
				return reply(400, {
					jsonrpc: "2.0",
					id: null,
					error: { code: -32700, message: "Parse error" },
				});
			}
			const answer = (result: unknown) =>
				reply(200, { jsonrpc: "2.0", id: message.id, result });
			// Notifications have no id and no answer; a cancelled request is answered, not left open.
			if (message.id === undefined) {
				if (message.method === "notifications/cancelled") {
					const requestId = (
						message.params as { requestId?: unknown } | undefined
					)?.requestId;
					pending.get(requestId)?.(errorResult("The call was cancelled."));
				}
				return reply(202);
			}
			if (message.method === "initialize")
				return answer({
					protocolVersion: PROTOCOL_VERSION,
					capabilities: { tools: {} },
					serverInfo: { name: CLAUDE_CODE_MCP_SERVER, version: "1.0.0" },
				});
			if (message.method === "ping") return answer({});
			if (message.method === "tools/list") {
				// A throw here would end the process, and with it every chat running in it.
				void (listed ? Promise.resolve(listed) : toolList(turn.tools)).then(
					(list) => answer({ tools: list }),
					() =>
						reply(200, {
							jsonrpc: "2.0",
							id: message.id,
							error: {
								code: -32603,
								message: "The tools could not be listed.",
							},
						}),
				);
				return;
			}
			if (message.method === "tools/call") {
				const params = (message.params ?? {}) as {
					name?: unknown;
					arguments?: unknown;
				};
				let settled = false;
				const startedAt = Date.now();
				debugStep("mcp:call", {
					id: String(message.id),
					name: String(params.name),
				});
				const finish = (result: unknown) => {
					if (settled) return;
					settled = true;
					debugStep("mcp:answer", {
						id: String(message.id),
						name: String(params.name),
						ms: Date.now() - startedAt,
						isError: Boolean((result as { isError?: boolean })?.isError),
						bytes: JSON.stringify(result ?? null).length,
					});
					clearTimeout(timer);
					pending.delete(message.id);
					answer(result);
				};
				// A call given up on while the person still reads the question would be
				// reported as failed and then happen anyway.
				const timer = turn.untimed?.includes(String(params.name))
					? undefined
					: setTimeout(
							() => finish(errorResult("The browser took too long to answer.")),
							input.callTimeoutMs ?? CALL_TIMEOUT_MS,
						);
				timer?.unref?.();
				pending.set(message.id, finish);
				// The CLI went away: nothing is left to answer.
				response.on("close", () => {
					if (!settled)
						debugStep("mcp:client-left", { id: String(message.id) });
					settled = true;
					clearTimeout(timer);
					pending.delete(message.id);
				});
				if (resting) return finish(errorResult("This turn is over."));
				void callTool(
					turn.tools,
					String(params.name),
					params.arguments,
					turn.onCall,
				).then(finish);
				return;
			}
			reply(200, {
				jsonrpc: "2.0",
				id: message.id,
				error: { code: -32601, message: "Method not found" },
			});
		});
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	const { port } = server.address() as { port: number };
	const configFile = path.join(
		input.directory ?? os.tmpdir(),
		`${input.filePrefix}-${randomBytes(8).toString("hex")}.json`,
	);
	fs.writeFileSync(
		configFile,
		JSON.stringify({
			mcpServers: {
				[CLAUDE_CODE_MCP_SERVER]: {
					type: "http",
					url: `http://127.0.0.1:${port}/mcp`,
					headers: { Authorization: `Bearer ${token}` },
				},
			},
		}),
		{ mode: 0o600 },
	);
	const settingsFile = input.afterTool
		? path.join(
				input.directory ?? os.tmpdir(),
				`${input.filePrefix}-settings-${randomBytes(8).toString("hex")}.json`,
			)
		: undefined;
	if (settingsFile)
		fs.writeFileSync(
			settingsFile,
			JSON.stringify({
				hooks: {
					...(input.afterTool
						? {
								PostToolUse: [
									{
										matcher: "Bash|Write|Edit|MultiEdit|NotebookEdit",
										hooks: [
											{
												type: "http",
												url: `http://127.0.0.1:${port}${POST_TOOL_HOOK_PATH}`,
												timeout: POST_TOOL_HOOK_TIMEOUT_S,
												headers: { Authorization: `Bearer ${token}` },
											},
										],
									},
								],
							}
						: {}),
				},
			}),
			{ mode: 0o600 },
		);
	/** Calls still waiting end with the turn: answered, never left open. */
	const endCalls = () => {
		for (const finish of [...pending.values()])
			finish(errorResult("This turn is over."));
	};
	return {
		configFile,
		...(settingsFile ? { settingsFile } : {}),
		toolNames: Object.keys(input.tools).map(
			(name) => `mcp__${CLAUDE_CODE_MCP_SERVER}__${name}`,
		),
		serve(next) {
			turn = next;
			listed = undefined;
			resting = false;
		},
		rest() {
			resting = true;
			endCalls();
		},
		close: () =>
			new Promise<void>((resolve) => {
				endCalls();
				fs.rmSync(configFile, { force: true });
				if (settingsFile) fs.rmSync(settingsFile, { force: true });
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}
