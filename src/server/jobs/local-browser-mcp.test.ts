import fs from "node:fs";
import http from "node:http";
import { jsonSchema, tool } from "ai";
import { afterEach, describe, expect, it } from "vitest";
import type { BrowserCall } from "#/domain/local-browser";
import { LOCAL_BROWSER_TOOL_NAMES } from "../services/local-browser-tools";
import {
	type LocalBrowserMcp,
	startLocalBrowserMcp,
} from "./local-browser-mcp";

/** What the endpoint answers, by method: only the parts these tests read. */
type Reply<Result> = { result: Result };
type InitializeReply = Reply<{ serverInfo: { name: string } }>;
type ToolListReply = Reply<{
	tools: {
		name: string;
		inputSchema: { properties: Record<string, unknown> };
	}[];
}>;
type ToolCallReply = Reply<{
	isError?: boolean;
	content: { type: string; text?: string }[];
}>;

let running: LocalBrowserMcp | undefined;
afterEach(async () => {
	await running?.close();
	running = undefined;
});

async function start(
	calls: BrowserCall[] = [],
	options: {
		callTimeoutMs?: number;
		hang?: (call: BrowserCall) => boolean;
	} = {},
) {
	running = await startLocalBrowserMcp({
		...(options.callTimeoutMs ? { callTimeoutMs: options.callTimeoutMs } : {}),
		browser: {
			call: async (call) => {
				calls.push(call);
				if (options.hang?.(call)) return new Promise(() => undefined);
				if (call.action === "screenshot") return { base64: "iVBORw0KGgo=" };
				if (call.action === "tool" && call.tool === "browser_scroll")
					throw new Error("The user took control.");
				return { url: "http://localhost:3000/", title: "App" };
			},
		},
	});
	const config = JSON.parse(fs.readFileSync(running.configFile, "utf8")) as {
		mcpServers: {
			ytimesy: { url: string; headers: { Authorization: string } };
		};
	};
	const server = config.mcpServers.ytimesy;
	const rpc = (
		body: unknown,
		headers: Record<string, string> = server.headers,
	) =>
		fetch(server.url, {
			method: "POST",
			headers: { "content-type": "application/json", ...headers },
			body: JSON.stringify(body),
		});
	return { server, rpc };
}

describe("the built-in browser as MCP tools for Claude Code", () => {
	it("serves the same tools under the route's server name, on a private config file", async () => {
		const { rpc } = await start();
		expect(running?.toolNames).toContain("mcp__ytimesy__browser_open");
		expect(running?.toolNames).toContain("mcp__ytimesy__browser_click");
		expect(
			(fs.statSync(running?.configFile as string).mode & 0o777).toString(8),
		).toBe("600");
		const init = (await (
			await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })
		).json()) as InitializeReply;
		expect(init.result.serverInfo.name).toBe("ytimesy");
		const list = (await (
			await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" })
		).json()) as ToolListReply;
		const names = list.result.tools.map((tool: { name: string }) => tool.name);
		// Exactly the allow-listed tools, under the route's names; nothing else is offered.
		expect([...names].sort()).toEqual([...LOCAL_BROWSER_TOOL_NAMES].sort());
		for (const gone of ["browser_snapshot", "browser_cdp", "browser_goto"])
			expect(names).not.toContain(gone);
		const open = list.result.tools.find(
			(tool: { name: string }) => tool.name === "browser_open",
		);
		expect(open?.inputSchema.properties.url).toBeDefined();
	});

	it("runs a tool call against the browser and returns a screenshot as an image", async () => {
		const calls: BrowserCall[] = [];
		const { rpc } = await start(calls);
		const opened = (await (
			await rpc({
				jsonrpc: "2.0",
				id: 3,
				method: "tools/call",
				params: {
					name: "browser_open",
					arguments: { url: "http://localhost:3000/" },
				},
			})
		).json()) as ToolCallReply;
		expect(opened.result.content[0].text).toContain("localhost:3000");
		const shot = (await (
			await rpc({
				jsonrpc: "2.0",
				id: 4,
				method: "tools/call",
				params: { name: "browser_screenshot", arguments: {} },
			})
		).json()) as ToolCallReply;
		expect(shot.result.content[0]).toEqual({
			type: "image",
			data: "iVBORw0KGgo=",
			mimeType: "image/png",
		});
		expect(calls.map((call) => call.action)).toEqual(["open", "screenshot"]);
	});

	it("reports a refusal or bad input as a tool error, not a crash", async () => {
		const { rpc } = await start();
		const refused = (await (
			await rpc({
				jsonrpc: "2.0",
				id: 5,
				method: "tools/call",
				params: { name: "browser_scroll", arguments: { x: 1, y: 1 } },
			})
		).json()) as ToolCallReply;
		expect(refused.result.isError).toBe(true);
		expect(refused.result.content[0].text).toContain("took control");
		const invalid = (await (
			await rpc({
				jsonrpc: "2.0",
				id: 6,
				method: "tools/call",
				params: { name: "browser_open", arguments: { url: "nope" } },
			})
		).json()) as ToolCallReply;
		expect(invalid.result.isError).toBe(true);
		const unknown = (await (
			await rpc({
				jsonrpc: "2.0",
				id: 7,
				method: "tools/call",
				params: { name: "bash", arguments: {} },
			})
		).json()) as ToolCallReply;
		expect(unknown.result.isError).toBe(true);
	});

	it("answers only requests with the turn's token, to a loopback host", async () => {
		const { server, rpc } = await start();
		expect(
			(await rpc({ jsonrpc: "2.0", id: 1, method: "ping" }, {})).status,
		).toBe(403);
		expect(
			(
				await rpc(
					{ jsonrpc: "2.0", id: 1, method: "ping" },
					{ Authorization: "Bearer wrong" },
				)
			).status,
		).toBe(403);
		const get = await fetch(server.url, { headers: server.headers });
		expect(get.status).toBe(405);
		// fetch cannot set Host; a DNS-rebinding page's request carries its own name there.
		const url = new URL(server.url);
		const status = await new Promise<number>((resolve, reject) => {
			const request = http.request(
				{
					host: url.hostname,
					port: url.port,
					path: url.pathname,
					method: "POST",
					headers: { ...server.headers, host: "evil.example" },
				},
				(response) => {
					response.resume();
					resolve(response.statusCode ?? 0);
				},
			);
			request.on("error", reject);
			request.end("{}");
		});
		expect(status).toBe(403);
	});

	it("stops listening and removes its config when the turn ends", async () => {
		const { server } = await start();
		const file = running?.configFile as string;
		await running?.close();
		running = undefined;
		expect(fs.existsSync(file)).toBe(false);
		await expect(
			fetch(server.url, {
				method: "POST",
				headers: server.headers,
				body: "{}",
			}),
		).rejects.toThrow();
	});

	it("answers a call that never settles with a plain tool error, quickly", async () => {
		const { rpc } = await start([], {
			callTimeoutMs: 80,
			hang: (call) => call.action === "open",
		});
		const started = Date.now();
		const answer = (await (
			await rpc({
				jsonrpc: "2.0",
				id: 20,
				method: "tools/call",
				params: {
					name: "browser_open",
					arguments: { url: "http://localhost:3000/" },
				},
			})
		).json()) as ToolCallReply;
		expect(Date.now() - started).toBeLessThan(2000);
		expect(answer.result.isError).toBe(true);
		expect(answer.result.content[0].text).toMatch(/too long/);
	});

	it("answers a cancelled call and one still pending when the turn ends", async () => {
		const { rpc } = await start([], { hang: () => true });
		const call = (id: number) =>
			rpc({
				jsonrpc: "2.0",
				id,
				method: "tools/call",
				params: {
					name: "browser_open",
					arguments: { url: "http://localhost:3000/" },
				},
			}).then((response) => response.json() as Promise<ToolCallReply>);
		const cancelled = call(21);
		const ended = call(22);
		await new Promise((resolve) => setTimeout(resolve, 50));
		await rpc({
			jsonrpc: "2.0",
			method: "notifications/cancelled",
			params: { requestId: 21 },
		});
		const first = await cancelled;
		expect(first.result.isError).toBe(true);
		expect(first.result.content[0].text).toMatch(/cancelled/);
		await running?.close();
		running = undefined;
		const second = await ended.catch(() => null);
		// Closed with the turn: answered as an error or the connection ended; never left open.
		if (second) expect(second.result.isError).toBe(true);
	});

	it("never gives up on a call that waits for the person", async () => {
		let answer: (value: unknown) => void = () => undefined;
		running = await startLocalBrowserMcp({
			callTimeoutMs: 30,
			untimed: ["ask_the_person"],
			extraTools: {
				ask_the_person: tool({
					inputSchema: jsonSchema({ type: "object", properties: {} }),
					execute: () =>
						new Promise((resolve) => {
							answer = resolve;
						}),
				}),
			},
		});
		const { url, headers } = JSON.parse(
			fs.readFileSync(running.configFile, "utf8"),
		).mcpServers.ytimesy;
		const call = fetch(url, {
			method: "POST",
			headers: { "content-type": "application/json", ...headers },
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 40,
				method: "tools/call",
				params: { name: "ask_the_person", arguments: {} },
			}),
		}).then((response) => response.json() as Promise<ToolCallReply>);
		await new Promise((resolve) => setTimeout(resolve, 200));
		answer({ moved: true });
		const { result } = await call;
		expect(result.isError).toBeUndefined();
		expect(result.content[0].text).toContain("moved");
	});

	it("keeps serving after a call timed out", async () => {
		let first = true;
		const { rpc } = await start([], {
			callTimeoutMs: 60,
			hang: () => {
				const hang = first;
				first = false;
				return hang;
			},
		});
		const open = (id: number) =>
			rpc({
				jsonrpc: "2.0",
				id,
				method: "tools/call",
				params: {
					name: "browser_open",
					arguments: { url: "http://localhost:3000/" },
				},
			}).then((response) => response.json() as Promise<ToolCallReply>);
		expect((await open(30)).result.isError).toBe(true);
		expect((await open(31)).result.isError).toBeUndefined();
	});
});

describe("a tool declared with a plain JSON schema (app_customize)", () => {
	const schema = {
		type: "object",
		properties: { request: { type: "string" } },
		required: ["request"],
	} as const;

	it("is listed and called; it never takes the local runner down", async () => {
		const got: unknown[] = [];
		running = await startLocalBrowserMcp({
			extraTools: {
				app_customize: tool({
					description: "Change the app",
					inputSchema: jsonSchema(
						schema as unknown as Parameters<typeof jsonSchema>[0],
					),
					execute: async (input: unknown) => {
						got.push(input);
						return "done";
					},
				}),
			},
		});
		const server = JSON.parse(fs.readFileSync(running.configFile, "utf8"))
			.mcpServers.ytimesy;
		const rpc = async <T>(body: unknown) =>
			(
				await fetch(server.url, {
					method: "POST",
					headers: { "content-type": "application/json", ...server.headers },
					body: JSON.stringify(body),
				})
			).json() as Promise<T>;
		const list = await rpc<ToolListReply>({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/list",
		});
		expect(list.result.tools[0].inputSchema).toMatchObject(schema);
		const called = await rpc<ToolCallReply>({
			jsonrpc: "2.0",
			id: 2,
			method: "tools/call",
			params: { name: "app_customize", arguments: { request: "blue" } },
		});
		expect(called.result.content[0].text).toContain("done");
		expect(got).toEqual([{ request: "blue" }]);
	});
});

describe("the hooks endpoint (information only)", () => {
	it("has no Stop hook: nothing in the settings can keep the CLI from finishing, and the endpoint is gone", async () => {
		running = await startLocalBrowserMcp({ afterTool: async () => null });
		const settings = JSON.parse(
			fs.readFileSync(running.settingsFile as string, "utf8"),
		);
		expect(Object.keys(settings.hooks)).toEqual(["PostToolUse"]);
		const hook = settings.hooks.PostToolUse[0].hooks[0];
		const stopUrl = hook.url.replace("/hook/post-tool", "/hook/stop");
		expect(
			(
				await fetch(stopUrl, {
					method: "POST",
					headers: { "content-type": "application/json", ...hook.headers },
					body: "{}",
				})
			).status,
		).toBe(403);
		const file = running.settingsFile as string;
		await running.close();
		running = undefined;
		expect(fs.existsSync(file)).toBe(false);
	});

	it("a PostToolUse hook posts the tool's name and answers the note as context for the model", async () => {
		const seen: string[] = [];
		running = await startLocalBrowserMcp({
			afterTool: async (tool) => {
				seen.push(tool);
				return "Self-check found: x";
			},
		});
		const hooks = JSON.parse(
			fs.readFileSync(running.settingsFile as string, "utf8"),
		).hooks.PostToolUse[0];
		expect(hooks.matcher).toBe("Bash|Write|Edit|MultiEdit|NotebookEdit");
		const hook = hooks.hooks[0];
		const answer = await (
			await fetch(hook.url, {
				method: "POST",
				headers: { "content-type": "application/json", ...hook.headers },
				body: JSON.stringify({ tool_name: "Edit" }),
			})
		).json();
		expect(seen).toEqual(["edit"]);
		expect(answer).toEqual({
			hookSpecificOutput: {
				hookEventName: "PostToolUse",
				additionalContext: "Self-check found: x",
			},
		});
	});

	it("has no hook or settings file when the turn has no checks", async () => {
		running = await startLocalBrowserMcp({});
		expect(running.settingsFile).toBeUndefined();
	});
});
