import { type ChildProcess, spawn } from "node:child_process";
import { Readable, Writable } from "node:stream";
import {
	ClientApp,
	type ClientConnection,
	ndJsonStream,
	RequestError,
} from "@agentclientprotocol/sdk";

/**
 * A client for one ACP agent process (Agent Client Protocol, JSON-RPC over
 * stdio), on the user's own computer. It starts the agent's own CLI, speaks
 * protocol version 1, and hands what the agent asks of its client (a
 * permission, a file, a terminal) to the caller's handlers. It never reads
 * or writes an agent's credentials: when an agent wants a sign-in, the caller
 * hears `AcpAuthRequired` and tells the person to sign in at a terminal.
 */

export const ACP_PROTOCOL_VERSION = 1;

/** The agent's JSON-RPC "authentication required" code. */
const AUTH_REQUIRED = -32000;

export type AcpFailure =
	| "exited"
	| "timeout"
	| "protocol"
	| "unavailable"
	| "auth";

export class AcpError extends Error {
	constructor(
		readonly failure: AcpFailure,
		message: string,
		/** The tail of the agent's stderr, for the person's error line. */
		readonly stderr = "",
	) {
		super(message);
		this.name = "AcpError";
	}
}

export type AcpAuthMethod = {
	readonly id: string;
	readonly name: string;
	/** "terminal" methods need the person at an interactive terminal. */
	readonly type: string;
};

export type AcpAgentInfo = {
	readonly name: string;
	readonly version: string;
	readonly authMethods: readonly AcpAuthMethod[];
	readonly loadSession: boolean;
	readonly resumeSession: boolean;
	readonly mcp: { readonly http: boolean; readonly sse: boolean };
};

export type AcpModel = { readonly id: string; readonly label: string };

export type AcpSessionInfo = {
	readonly sessionId: string;
	/** The agent's own model choices, from its config options (empty when it has none). */
	readonly models: readonly AcpModel[];
	readonly currentModel: string | null;
	/** The config option the models came from. */
	readonly modelConfigId: string | null;
};

/** An MCP server the agent starts itself (stdio is mandatory for every agent). */
export type AcpMcpServer = {
	readonly name: string;
	readonly command: string;
	readonly args: readonly string[];
	readonly env?: readonly { name: string; value: string }[];
};

type Row = Record<string, unknown>;
const row = (value: unknown): Row | null =>
	value && typeof value === "object" && !Array.isArray(value)
		? (value as Row)
		: null;

/** The model choices of a session's config options (category "model"), groups flattened. */
export function acpModelsOf(configOptions: unknown): {
	models: AcpModel[];
	current: string | null;
	configId: string | null;
} {
	const options = Array.isArray(configOptions) ? configOptions : [];
	const found =
		options.find((option) => row(option)?.category === "model") ??
		options.find((option) => row(option)?.id === "model");
	const option = row(found);
	if (!option || option.type === "boolean")
		return { models: [], current: null, configId: null };
	const values = Array.isArray(option.options) ? option.options : [];
	const models = values.flatMap((entry): AcpModel[] => {
		const item = row(entry);
		if (Array.isArray(item?.options))
			return item.options.flatMap((inner): AcpModel[] => {
				const value = row(inner);
				return typeof value?.value === "string"
					? [{ id: value.value, label: String(value.name ?? value.value) }]
					: [];
			});
		return typeof item?.value === "string"
			? [{ id: item.value, label: String(item.name ?? item.value) }]
			: [];
	});
	return {
		models,
		current:
			typeof option.currentValue === "string" ? option.currentValue : null,
		configId: typeof option.id === "string" ? option.id : null,
	};
}

export type AcpHandlers = {
	/** A `session/update` (any kind), in the order the agent sent it. */
	onUpdate(sessionId: string, update: unknown): void;
	/** `session/request_permission`: the ACP outcome to answer with. */
	permission(request: {
		toolCall?: unknown;
		options?: unknown;
	}): Promise<unknown> | unknown;
	readTextFile(params: Row): Promise<{ content: string }>;
	writeTextFile(params: Row): Promise<Record<string, never>>;
	terminal?: {
		create(params: Row): Promise<{ terminalId: string }>;
		output(params: Row): Promise<unknown>;
		waitForExit(params: Row): Promise<unknown>;
		kill(params: Row): Promise<Record<string, never>>;
		release(params: Row): Promise<Record<string, never>>;
	};
};

export type AcpStart = {
	readonly command: string;
	readonly args: readonly string[];
	readonly cwd: string;
	readonly env: NodeJS.ProcessEnv;
};

export type AcpTimeouts = {
	readonly initializeMs: number;
	readonly sessionMs: number;
	/** The longest the agent may be silent during a prompt. */
	readonly idleMs: number;
	/** How long a cancelled prompt may take to stop before the process is ended. */
	readonly cancelMs: number;
};

export const ACP_TIMEOUTS: AcpTimeouts = {
	initializeMs: 30_000,
	sessionMs: 60_000,
	idleMs: 15 * 60_000,
	cancelMs: 5_000,
};

/** Ends the agent and everything it started. */
function endProcess(child: ChildProcess, signal: NodeJS.Signals = "SIGTERM") {
	if (!child.pid || child.exitCode !== null || child.signalCode) return;
	try {
		if (process.platform === "win32")
			spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
				stdio: "ignore",
				windowsHide: true,
			});
		else process.kill(-child.pid, signal);
	} catch {
		child.kill(signal);
	}
}

export class AcpAgentProcess {
	private stderr = "";
	private lastActivity = Date.now();
	private closed = false;
	private readonly dead: Promise<never>;
	private conn!: ClientConnection;
	/** Settles when the agent process has ended. */
	readonly exited: Promise<{ code: number | null; signal: string | null }>;

	private constructor(
		private readonly child: ChildProcess,
		private readonly timeouts: AcpTimeouts,
	) {
		this.exited = new Promise((resolve) => {
			child.on("close", (code, signal) => resolve({ code, signal }));
			child.on("error", () => resolve({ code: null, signal: null }));
		});
		let reject: (error: AcpError) => void = () => undefined;
		this.dead = new Promise<never>((_, fail) => {
			reject = fail;
		});
		this.dead.catch(() => undefined);
		child.on("error", (error) =>
			reject(
				new AcpError(
					"unavailable",
					`The agent could not be started: ${error.message}`,
				),
			),
		);
		child.on("close", (code, signal) => {
			if (this.closed) return;
			reject(this.exitError(code, signal));
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			this.stderr = (this.stderr + chunk.toString("utf8")).slice(-4_000);
		});
	}

	private exitError(code: number | null, signal: string | null) {
		return new AcpError(
			"exited",
			`The agent stopped${code !== null ? ` (exit ${code})` : signal ? ` (${signal})` : ""}.`,
			this.stderr,
		);
	}

	/** Starts the agent and the connection to it; nothing is sent yet. */
	static start(
		launch: AcpStart,
		handlers: AcpHandlers,
		timeouts: AcpTimeouts = ACP_TIMEOUTS,
	): AcpAgentProcess {
		const child = spawn(launch.command, [...launch.args], {
			cwd: launch.cwd,
			env: launch.env,
			detached: process.platform !== "win32",
			windowsHide: true,
			stdio: ["pipe", "pipe", "pipe"],
		});
		const agent = new AcpAgentProcess(child, timeouts);
		// A broken pipe after the agent died is not news: the exit says it.
		child.stdin?.on("error", () => undefined);
		const stream = ndJsonStream(
			Writable.toWeb(child.stdin as Writable) as WritableStream<Uint8Array>,
			Readable.toWeb(child.stdout as Readable) as ReadableStream<Uint8Array>,
		);
		const app = new ClientApp({ name: "ytimesy" });
		const touch = () => {
			agent.lastActivity = Date.now();
		};
		app.onNotification("session/update", ({ params }) => {
			touch();
			const message = row(params);
			handlers.onUpdate(String(message?.sessionId ?? ""), message?.update);
		});
		app.onRequest("session/request_permission", async ({ params }) => {
			touch();
			return { outcome: await handlers.permission(params as Row) } as never;
		});
		app.onRequest("fs/read_text_file", async ({ params }) => {
			touch();
			return (await handlers.readTextFile(params as Row)) as never;
		});
		app.onRequest("fs/write_text_file", async ({ params }) => {
			touch();
			return (await handlers.writeTextFile(params as Row)) as never;
		});
		const terminal = handlers.terminal;
		if (terminal) {
			app.onRequest("terminal/create", async ({ params }) => {
				touch();
				return (await terminal.create(params as Row)) as never;
			});
			app.onRequest("terminal/output", async ({ params }) => {
				touch();
				return (await terminal.output(params as Row)) as never;
			});
			app.onRequest("terminal/wait_for_exit", async ({ params }) => {
				touch();
				return (await terminal.waitForExit(params as Row)) as never;
			});
			app.onRequest("terminal/kill", async ({ params }) => {
				touch();
				return (await terminal.kill(params as Row)) as never;
			});
			app.onRequest("terminal/release", async ({ params }) => {
				touch();
				return (await terminal.release(params as Row)) as never;
			});
		}
		agent.conn = app.connect(stream);
		agent.terminalOffered = Boolean(terminal);
		return agent;
	}

	private terminalOffered = false;

	private call<T>(
		method: string,
		params: unknown,
		options: { timeoutMs?: number; idle?: boolean } = {},
	): Promise<T> {
		const request = (
			this.conn.agent as unknown as {
				request(method: string, params: unknown): Promise<unknown>;
			}
		)
			.request(method, params)
			.catch(async (error: unknown) => {
				if (error instanceof AcpError) throw error;
				if (error instanceof RequestError) {
					if (error.code === AUTH_REQUIRED)
						throw new AcpError(
							"auth",
							"The agent asks for a sign-in.",
							this.stderr,
						);
					throw new AcpError("protocol", error.message, this.stderr);
				}
				// A connection that closed under the request: the process's own
				// exit says why, and follows within a moment.
				const exit = await Promise.race([
					this.exited,
					new Promise<null>((resolve) =>
						setTimeout(() => resolve(null), 1_000),
					),
				]);
				if (exit) throw this.exitError(exit.code, exit.signal);
				throw new AcpError(
					"protocol",
					error instanceof Error ? error.message : "The agent refused.",
					this.stderr,
				);
			});
		let timer: NodeJS.Timeout | undefined;
		const limit = new Promise<never>((_, reject) => {
			const arm = () => {
				timer = setTimeout(
					() => {
						// An idle limit is measured from the agent's last word.
						if (
							options.idle &&
							Date.now() - this.lastActivity < (options.timeoutMs ?? 0)
						)
							return arm();
						reject(
							new AcpError(
								"timeout",
								options.idle
									? "The agent went quiet."
									: "The agent did not answer in time.",
								this.stderr,
							),
						);
					},
					options.idle
						? Math.max(
								1,
								(options.timeoutMs ?? 0) - (Date.now() - this.lastActivity),
							)
						: (options.timeoutMs ?? 60_000),
				);
			};
			arm();
		});
		limit.catch(() => undefined);
		return Promise.race([request, this.dead, limit]).finally(() =>
			clearTimeout(timer),
		) as Promise<T>;
	}

	async initialize(clientVersion = "0"): Promise<AcpAgentInfo> {
		const response = row(
			await this.call(
				"initialize",
				{
					protocolVersion: ACP_PROTOCOL_VERSION,
					clientCapabilities: {
						fs: { readTextFile: true, writeTextFile: true },
						terminal: this.terminalOffered,
					},
					clientInfo: {
						name: "ytimesy",
						title: "ytimesy",
						version: clientVersion,
					},
				},
				{ timeoutMs: this.timeouts.initializeMs },
			),
		);
		if (!response || response.protocolVersion !== ACP_PROTOCOL_VERSION)
			throw new AcpError(
				"protocol",
				"The agent does not speak ACP version 1.",
				this.stderr,
			);
		const capabilities = row(response.agentCapabilities) ?? {};
		const session = row(capabilities.sessionCapabilities) ?? {};
		const mcp = row(capabilities.mcpCapabilities) ?? {};
		const info = row(response.agentInfo) ?? {};
		return {
			name: String(info.name ?? ""),
			version: String(info.version ?? ""),
			authMethods: (Array.isArray(response.authMethods)
				? response.authMethods
				: []
			).flatMap((method): AcpAuthMethod[] => {
				const item = row(method);
				return typeof item?.id === "string"
					? [
							{
								id: item.id,
								name: String(item.name ?? item.id),
								type: typeof item.type === "string" ? item.type : "agent",
							},
						]
					: [];
			}),
			loadSession: capabilities.loadSession === true,
			resumeSession: session.resume != null && session.resume !== false,
			mcp: { http: mcp.http === true, sse: mcp.sse === true },
		};
	}

	async authenticate(methodId: string): Promise<void> {
		await this.call(
			"authenticate",
			{ methodId },
			{ timeoutMs: this.timeouts.sessionMs },
		);
	}

	private sessionInfo(sessionId: string, response: Row | null): AcpSessionInfo {
		const { models, current, configId } = acpModelsOf(response?.configOptions);
		return {
			sessionId,
			models,
			currentModel: current,
			modelConfigId: configId,
		};
	}

	async newSession(input: {
		cwd: string;
		mcpServers?: readonly AcpMcpServer[];
	}): Promise<AcpSessionInfo> {
		const response = row(
			await this.call(
				"session/new",
				{
					cwd: input.cwd,
					mcpServers: (input.mcpServers ?? []).map((server) => ({
						name: server.name,
						command: server.command,
						args: [...server.args],
						env: [...(server.env ?? [])],
					})),
				},
				{ timeoutMs: this.timeouts.sessionMs },
			),
		);
		if (typeof response?.sessionId !== "string")
			throw new AcpError(
				"protocol",
				"The agent started no session.",
				this.stderr,
			);
		return this.sessionInfo(response.sessionId, response);
	}

	/** Picks the session up again (`session/resume`, else `session/load`; load replays history, which the caller drops). */
	async resumeSession(input: {
		sessionId: string;
		cwd: string;
		method: "session/resume" | "session/load";
		mcpServers?: readonly AcpMcpServer[];
	}): Promise<AcpSessionInfo> {
		const response = row(
			await this.call(
				input.method,
				{
					sessionId: input.sessionId,
					cwd: input.cwd,
					mcpServers: (input.mcpServers ?? []).map((server) => ({
						name: server.name,
						command: server.command,
						args: [...server.args],
						env: [...(server.env ?? [])],
					})),
				},
				{ timeoutMs: this.timeouts.sessionMs },
			),
		);
		return this.sessionInfo(input.sessionId, response);
	}

	async setConfigOption(
		sessionId: string,
		configId: string,
		value: string,
	): Promise<void> {
		await this.call(
			"session/set_config_option",
			{ sessionId, configId, value },
			{ timeoutMs: this.timeouts.sessionMs },
		);
	}

	/** Sends the prompt and waits for the agent's stop reason; the turn's updates arrive through `onUpdate`. */
	async prompt(sessionId: string, text: string): Promise<string> {
		this.lastActivity = Date.now();
		const response = row(
			await this.call(
				"session/prompt",
				{ sessionId, prompt: [{ type: "text", text }] },
				{ timeoutMs: this.timeouts.idleMs, idle: true },
			),
		);
		// Updates sent just before the answer are handled before it is returned.
		await new Promise((resolve) => setImmediate(resolve));
		return typeof response?.stopReason === "string"
			? response.stopReason
			: "end_turn";
	}

	/** Asks the agent to stop the turn (the prompt then answers "cancelled"). */
	cancel(sessionId: string): void {
		void (
			this.conn.agent as unknown as {
				notify(method: string, params: unknown): Promise<void>;
			}
		)
			.notify("session/cancel", { sessionId })
			.catch(() => undefined);
		// An agent that does not stop in time is ended.
		setTimeout(() => this.kill(), this.timeouts.cancelMs).unref();
	}

	/** Ends the process group (the agent and what it started). */
	kill(): void {
		endProcess(this.child);
	}

	/** Closes the connection and ends the agent. */
	close(): void {
		this.closed = true;
		try {
			this.conn.close();
		} catch {
			// Already closed.
		}
		endProcess(this.child);
		setTimeout(() => endProcess(this.child, "SIGKILL"), 2_000).unref();
	}

	get stderrTail() {
		return this.stderr;
	}
}
