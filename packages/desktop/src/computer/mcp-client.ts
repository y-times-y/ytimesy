/**
 * A small MCP client over newline-delimited JSON: just what the computer-tools
 * helper needs (initialize, list tools, call a tool). The transport is any pair
 * of lines in and lines out, so tests wire it to a fake helper and the real
 * one is wired through launchd (launchd.ts).
 */

export interface LineTransport {
	send(line: string): void;
	onLine(callback: (line: string) => void): void;
	onClose(callback: () => void): void;
	close(): void;
}

export type McpToolResult = {
	readonly content: readonly {
		readonly type: string;
		readonly text?: string;
		readonly data?: string;
		readonly mimeType?: string;
	}[];
	readonly structuredContent?: unknown;
};

const PROTOCOL_VERSION = "2025-06-18";

export function createMcpClient(
	transport: LineTransport,
	options: { readonly timeoutMs?: number; readonly label?: string } = {},
) {
	const defaultTimeout = options.timeoutMs ?? 30_000;
	const label = options.label ?? "computer helper";
	let next = 1;
	let closed = false;
	const pending = new Map<
		number,
		{ resolve(value: unknown): void; reject(error: Error): void }
	>();
	const failAll = (message: string) => {
		for (const [id, waiting] of pending) {
			pending.delete(id);
			waiting.reject(new Error(message));
		}
	};
	transport.onLine((line) => {
		let message: {
			id?: number;
			result?: unknown;
			error?: { message?: string };
		};
		try {
			message = JSON.parse(line);
		} catch {
			return;
		}
		if (typeof message.id !== "number") return;
		const waiting = pending.get(message.id);
		if (!waiting) return;
		pending.delete(message.id);
		if (message.error)
			waiting.reject(new Error(message.error.message ?? "The helper failed."));
		else waiting.resolve(message.result);
	});
	transport.onClose(() => {
		closed = true;
		failAll(`The ${label} stopped.`);
	});

	function request(
		method: string,
		params: Record<string, unknown>,
		call: { signal?: AbortSignal | undefined; timeoutMs?: number } = {},
	): Promise<unknown> {
		if (closed) return Promise.reject(new Error(`The ${label} stopped.`));
		call.signal?.throwIfAborted();
		const id = next++;
		return new Promise<unknown>((resolve, reject) => {
			const timer = setTimeout(() => {
				pending.delete(id);
				reject(new Error(`The ${label} took too long to answer.`));
			}, call.timeoutMs ?? defaultTimeout);
			timer.unref?.();
			const done = () => clearTimeout(timer);
			pending.set(id, {
				resolve: (value) => {
					done();
					resolve(value);
				},
				reject: (error) => {
					done();
					reject(error);
				},
			});
			call.signal?.addEventListener(
				"abort",
				() => {
					pending.delete(id);
					done();
					reject(new Error("The call was cancelled."));
				},
				{ once: true },
			);
			transport.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
		});
	}

	return {
		async initialize(): Promise<void> {
			await request("initialize", {
				protocolVersion: PROTOCOL_VERSION,
				capabilities: {},
				clientInfo: { name: "ytimesy", version: "1" },
			});
			transport.send(
				JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
			);
		},
		async listTools(): Promise<string[]> {
			const result = (await request("tools/list", {})) as {
				tools?: { name: string }[];
			};
			return (result.tools ?? []).map((tool) => tool.name);
		},
		async callTool(
			name: string,
			args: Record<string, unknown>,
			call: { signal?: AbortSignal; timeoutMs?: number } = {},
		): Promise<McpToolResult> {
			const result = (await request(
				"tools/call",
				{ name, arguments: args },
				call,
			)) as McpToolResult & { isError?: boolean };
			if (result.isError) {
				const text = result.content.find((part) => part.type === "text")?.text;
				throw new Error(text || "The helper refused.");
			}
			return result;
		},
		/** The helper went away, or the client was closed: start a new one. */
		isClosed: (): boolean => closed,
		close(): void {
			if (closed) return;
			closed = true;
			failAll(`The ${label} stopped.`);
			transport.close();
		},
	};
}

export type McpClient = ReturnType<typeof createMcpClient>;
