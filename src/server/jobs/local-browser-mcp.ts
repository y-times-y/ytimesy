import { randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { ToolSet } from "ai";
import { z } from "zod";
import { CLAUDE_CODE_MCP_SERVER } from "#/domain/claude-code-stream";
import type { LocalBrowserPort } from "#/domain/local-browser";
import { localBrowserTools } from "../services/local-browser-tools";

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

type JsonRpc = { id?: unknown; method?: string; params?: unknown };

function toolList(tools: ToolSet) {
	return Object.entries(tools).map(([name, definition]) => ({
		name,
		description: String(definition.description ?? ""),
		inputSchema: z.toJSONSchema(definition.inputSchema as z.ZodType),
	}));
}

async function callTool(
	tools: ToolSet,
	name: string,
	args: unknown,
): Promise<{ content: unknown[]; isError?: boolean }> {
	const definition = tools[name];
	if (!definition?.execute)
		return {
			content: [{ type: "text", text: "Unknown tool." }],
			isError: true,
		};
	try {
		const parsed = (definition.inputSchema as z.ZodType).parse(args ?? {});
		const output = await definition.execute(
			parsed as never,
			{
				toolCallId: `mcp-${randomBytes(6).toString("hex")}`,
				messages: [],
				context: {},
			} as never,
		);
		const value = output as { base64?: unknown };
		if (name === "browser_screenshot" && typeof value?.base64 === "string")
			return {
				content: [{ type: "image", data: value.base64, mimeType: "image/png" }],
			};
		return {
			content: [{ type: "text", text: JSON.stringify(output ?? null) }],
		};
	} catch (error) {
		return {
			content: [
				{
					type: "text",
					text: error instanceof Error ? error.message : "The browser failed.",
				},
			],
			isError: true,
		};
	}
}

export type LocalBrowserMcp = {
	/** `--mcp-config` value: a private file naming this server and its token. */
	readonly configFile: string;
	/** The tool names as Claude Code calls them. */
	readonly toolNames: readonly string[];
	close(): Promise<void>;
};

export async function startLocalBrowserMcp(input: {
	browser: LocalBrowserPort;
	signal?: AbortSignal;
	/** Where the config file goes (default: the OS temp folder). */
	directory?: string;
}): Promise<LocalBrowserMcp> {
	const token = randomBytes(24).toString("base64url");
	const tools = localBrowserTools({
		browser: input.browser,
		readOnly: false,
		signal: input.signal ?? new AbortController().signal,
		once: (_id, run) => run(),
	});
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
		if (!authorized(request) || request.url !== "/mcp") return reply(403);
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
			// Notifications have no id and no answer.
			if (message.id === undefined) return reply(202);
			if (message.method === "initialize")
				return answer({
					protocolVersion: PROTOCOL_VERSION,
					capabilities: { tools: {} },
					serverInfo: { name: CLAUDE_CODE_MCP_SERVER, version: "1.0.0" },
				});
			if (message.method === "ping") return answer({});
			if (message.method === "tools/list")
				return answer({ tools: toolList(tools) });
			if (message.method === "tools/call") {
				const params = (message.params ?? {}) as {
					name?: unknown;
					arguments?: unknown;
				};
				void callTool(tools, String(params.name), params.arguments).then(
					answer,
				);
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
		`ytimesy-browser-mcp-${randomBytes(8).toString("hex")}.json`,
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
	return {
		configFile,
		toolNames: Object.keys(tools).map(
			(name) => `mcp__${CLAUDE_CODE_MCP_SERVER}__${name}`,
		),
		close: () =>
			new Promise<void>((resolve) => {
				fs.rmSync(configFile, { force: true });
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}
