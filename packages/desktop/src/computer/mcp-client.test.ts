import { describe, expect, it } from "vitest";
import { createMcpClient, type LineTransport } from "./mcp-client.ts";

/** A helper that answers like an MCP server over lines, in memory. */
function fakeHelper(
	handler: (
		method: string,
		params: Record<string, unknown>,
	) => unknown | Promise<unknown>,
) {
	let onLine: (line: string) => void = () => undefined;
	let onClose: () => void = () => undefined;
	const received: string[] = [];
	const transport: LineTransport = {
		send(line) {
			received.push(line);
			const message = JSON.parse(line) as {
				id?: number;
				method: string;
				params?: Record<string, unknown>;
			};
			if (message.id === undefined) return;
			void Promise.resolve(handler(message.method, message.params ?? {})).then(
				(result) =>
					onLine(JSON.stringify({ jsonrpc: "2.0", id: message.id, result })),
				(error: Error) =>
					onLine(
						JSON.stringify({
							jsonrpc: "2.0",
							id: message.id,
							error: { code: -32000, message: error.message },
						}),
					),
			);
		},
		onLine: (callback) => {
			onLine = callback;
		},
		onClose: (callback) => {
			onClose = callback;
		},
		close: () => onClose(),
	};
	return { transport, received, die: () => onClose() };
}

describe("MCP client", () => {
	it("initializes, then calls a tool and returns its structured result", async () => {
		const helper = fakeHelper((method, params) => {
			if (method === "initialize")
				return { serverInfo: { name: "helper", version: "1" } };
			if (method === "tools/list")
				return { tools: [{ name: "list_apps" }, { name: "click" }] };
			if (method === "tools/call")
				return {
					content: [{ type: "text", text: "ok" }],
					structuredContent: { echoed: params.name },
				};
			return {};
		});
		const client = createMcpClient(helper.transport);
		await client.initialize();
		expect(await client.listTools()).toEqual(["list_apps", "click"]);
		const result = await client.callTool("list_apps", { page_size: 2 });
		expect(result.structuredContent).toEqual({ echoed: "list_apps" });
		// The notification that finishes the handshake was sent.
		expect(
			helper.received.some((line) =>
				line.includes("notifications/initialized"),
			),
		).toBe(true);
	});

	it("passes a tool's error through as an Error with its text", async () => {
		const helper = fakeHelper((method) => {
			if (method === "tools/call")
				return {
					isError: true,
					content: [{ type: "text", text: "macOS Accessibility is required" }],
				};
			return {};
		});
		const client = createMcpClient(helper.transport);
		await expect(client.callTool("click", {})).rejects.toThrow(
			"macOS Accessibility is required",
		);
	});

	it("fails a call that takes too long and a call whose signal aborts", async () => {
		const helper = fakeHelper(() => new Promise(() => undefined));
		const client = createMcpClient(helper.transport, { timeoutMs: 20 });
		await expect(client.callTool("click", {})).rejects.toThrow("took too long");
		const controller = new AbortController();
		const pending = client.callTool(
			"click",
			{},
			{ signal: controller.signal, timeoutMs: 5_000 },
		);
		controller.abort();
		await expect(pending).rejects.toThrow("cancelled");
	});

	it("fails every waiting call when the helper goes away", async () => {
		const helper = fakeHelper(() => new Promise(() => undefined));
		const client = createMcpClient(helper.transport, { timeoutMs: 5_000 });
		const pending = client.callTool("click", {});
		helper.die();
		await expect(pending).rejects.toThrow("stopped");
		await expect(client.callTool("click", {})).rejects.toThrow("stopped");
	});

	it("ignores lines that are not JSON", async () => {
		let push: (line: string) => void = () => undefined;
		const client = createMcpClient({
			send: () => undefined,
			onLine: (callback) => {
				push = callback;
			},
			onClose: () => undefined,
			close: () => undefined,
		});
		expect(() => push("not json")).not.toThrow();
		void client;
	});
});
