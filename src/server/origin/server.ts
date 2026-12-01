import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import type { Duplex } from "node:stream";
import { Readable } from "node:stream";
import type { Pool } from "pg";
import { type WebSocket, WebSocketServer } from "ws";
import { openDatabaseScopeOnPool } from "../adapters/database-scope";
import {
	type ClaudeCodeEdgeHost,
	isClaudeCodeEdgePath,
	routeClaudeCodeHost,
} from "../edge/claude-code-routes";
import { isGitEdgePath, routeGitEdge } from "../edge/git-routes";
import { routeTurnBoxHost, type TurnBoxHost } from "../edge/turn-box-host";
import { isTurnBoxEdgePath } from "../edge/turn-box-routes";
import { EdgeDoClient } from "./edge-do-client";
import { forwardToEdge } from "./forward";
import {
	originClaudeCodeHost,
	originTurnBoxHost,
	pendingUpgrades,
	UPGRADE_HEADER,
} from "./host";

/** Close code of a socket the origin ends on purpose (restart): the box reconnects (RFC 6455, 1012 "service restart"). */
export const ORIGIN_RESTART_CLOSE = 1012;

export type OriginOptions = {
	/** The environment the handlers read (process.env; SSM-loaded before boot). */
	readonly env: Record<string, string | undefined>;
	readonly pool: Pool;
	/** The edge Worker's public URL: the shim and the DO-held paths go there. */
	readonly edgeUrl: string;
	readonly shimSecret: string;
	readonly build?: string;
	readonly fetch?: typeof fetch;
	/** Test hook: replaces the box host (its database and shim). */
	readonly boxHost?: TurnBoxHost;
	/** Test hook: replaces the Claude Code host. */
	readonly claudeHost?: ClaudeCodeEdgeHost;
	readonly log?: (message: string, detail?: Record<string, unknown>) => void;
};

/**
 * The origin: the edge Worker's CPU-heavy routes on a Node http server
 * (`/box/v1/*` and its sockets, `/claude-code/*`, `/git/*`, `/machine-git/grant`,
 * `/delta`), with the same handlers and the same authentication; the Worker
 * keeps serving all of them as the boxes' fallback. `/healthz` answers 503
 * once draining.
 */
export function createOrigin(options: OriginOptions) {
	const log = options.log ?? ((m, d) => console.warn(m, d));
	const edge = new EdgeDoClient({
		edgeUrl: options.edgeUrl,
		secret: options.shimSecret,
		fetch: options.fetch,
	});
	const boxHost =
		options.boxHost ??
		originTurnBoxHost({ env: options.env, pool: options.pool, edge });
	const claudeHost =
		options.claudeHost ??
		originClaudeCodeHost({
			env: options.env,
			pool: options.pool,
			edgeUrl: options.edgeUrl,
			fetch: options.fetch,
		});
	const gitScope = async <T>(run: () => Promise<T>) => {
		const opened = openDatabaseScopeOnPool(options.pool);
		try {
			return await opened.run(run);
		} finally {
			await opened.close();
		}
	};
	let draining = false;
	const sockets = new Set<WebSocket>();
	const inflight = new Set<Promise<unknown>>();
	const wss = new WebSocketServer({
		noServer: true,
		maxPayload: 9 * 1024 * 1024,
	});

	/** Passes a request the Worker's Durable Object answers (/delta) on, unchanged: the Worker checks its signature. */
	const passToEdge = (request: Request) =>
		forwardToEdge(options.fetch ?? fetch, options.edgeUrl, request);

	async function handle(request: Request): Promise<Response> {
		const path = new URL(request.url).pathname;
		if (path === "/healthz" || path === "/health") {
			if (request.method !== "GET") return new Response(null, { status: 405 });
			return Response.json(
				{ ok: !draining, draining, build: options.build ?? null },
				{
					status: draining ? 503 : 200,
					headers: { "cache-control": "no-store" },
				},
			);
		}
		if (draining) return new Response(null, { status: 503 });
		if (isTurnBoxEdgePath(path)) return routeTurnBoxHost(request, boxHost);
		if (isClaudeCodeEdgePath(path))
			return routeClaudeCodeHost(request, claudeHost, (promise) => {
				const tracked = promise.catch(() => undefined);
				inflight.add(tracked);
				void tracked.finally(() => inflight.delete(tracked));
			});
		if (isGitEdgePath(path))
			return routeGitEdge(request, options.env, gitScope);
		if (path === "/delta" && request.method === "POST")
			return passToEdge(request);
		return new Response(null, { status: 404 });
	}

	async function safeHandle(request: Request) {
		try {
			return await handle(request);
		} catch (error) {
			log("The origin could not serve a request.", {
				name: error instanceof Error ? error.name : typeof error,
			});
			return new Response(null, { status: 503 });
		}
	}

	const server: Server = createServer((req, res) => {
		const work = serveHttp(req, res);
		inflight.add(work);
		void work.finally(() => inflight.delete(work));
	});

	// A held Claude Code call waits up to an hour (CLAUDE_CODE_CALL_TIMEOUT_MS)
	// and a model stream as long as it runs: no per-request time limit. A
	// connection idle longer than cloudflared's pool keeps is closed.
	server.requestTimeout = 0;
	server.headersTimeout = 60_000;
	server.keepAliveTimeout = 75_000;

	async function serveHttp(req: IncomingMessage, res: ServerResponse) {
		const abort = new AbortController();
		res.on("close", () => abort.abort());
		const response = await safeHandle(toRequest(req, abort.signal));
		await writeResponse(res, response);
	}

	server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
		const work = serveUpgrade(req, socket, head);
		inflight.add(work);
		void work.finally(() => inflight.delete(work));
	});

	async function serveUpgrade(
		req: IncomingMessage,
		socket: Duplex,
		head: Buffer,
	) {
		socket.on("error", () => undefined);
		const response = await safeHandle(toRequest(req));
		const pending = pendingUpgrades.get(response);
		if (!pending || response.headers.get(UPGRADE_HEADER) !== "1") {
			// A refusal (401, 403, 404, 426, 503): answered as plain HTTP.
			const body = response.body
				? Buffer.from(await response.arrayBuffer())
				: Buffer.alloc(0);
			socket.write(
				`HTTP/1.1 ${response.status} ${response.statusText || "Refused"}\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n`,
			);
			socket.end(body);
			return;
		}
		if (draining || socket.destroyed) {
			pending.abandon();
			socket.destroy();
			return;
		}
		wss.handleUpgrade(req, socket as never, head, (ws) => {
			sockets.add(ws);
			ws.on("close", () => sockets.delete(ws));
			pending.attach(ws);
		});
	}

	return {
		server,
		/** Number of box sockets open. */
		get socketCount() {
			return sockets.size;
		},
		get draining() {
			return draining;
		},
		listen(port: number, host?: string) {
			return new Promise<number>((resolve, reject) => {
				server.once("error", reject);
				server.listen(port, host, () => {
					const address = server.address();
					resolve(typeof address === "object" && address ? address.port : port);
				});
			});
		},
		/**
		 * Graceful shutdown: /healthz turns 503, no new connection is taken,
		 * every box socket closes with 1012 (the box reconnects to its next
		 * base URL), in-flight requests get `graceMs` to finish.
		 */
		async shutdown(graceMs = 15_000) {
			if (draining) return;
			draining = true;
			const closed = new Promise<void>((resolve) =>
				server.close(() => resolve()),
			);
			for (const ws of sockets)
				try {
					ws.close(ORIGIN_RESTART_CLOSE, "origin restarting");
				} catch {
					ws.terminate();
				}
			const timer = setTimeout(() => {
				for (const ws of sockets) ws.terminate();
				server.closeAllConnections();
			}, graceMs);
			timer.unref();
			await Promise.race([
				Promise.allSettled([...inflight]).then(() => closed),
				new Promise((resolve) => setTimeout(resolve, graceMs + 500).unref()),
			]);
			clearTimeout(timer);
			server.closeAllConnections();
		},
	};
}

const HOP_BY_HOP = new Set([
	"connection",
	"keep-alive",
	"transfer-encoding",
	"upgrade-insecure-requests",
]);

function toRequest(req: IncomingMessage, signal?: AbortSignal) {
	const headers = new Headers();
	for (const [name, value] of Object.entries(req.headers)) {
		if (value === undefined || HOP_BY_HOP.has(name)) continue;
		if (Array.isArray(value))
			for (const item of value) headers.append(name, item);
		else headers.set(name, value);
	}
	const method = req.method ?? "GET";
	const hasBody = method !== "GET" && method !== "HEAD";
	return new Request(
		`http://${req.headers.host ?? "origin.local"}${req.url ?? "/"}`,
		{
			method,
			headers,
			body: hasBody ? (Readable.toWeb(req) as ReadableStream) : null,
			...(hasBody ? { duplex: "half" } : {}),
			...(signal ? { signal } : {}),
		} as RequestInit,
	);
}

async function writeResponse(res: ServerResponse, response: Response) {
	if (res.writableEnded || res.destroyed) {
		await response.body?.cancel().catch(() => undefined);
		return;
	}
	const headers: Record<string, string | string[]> = {};
	for (const [name, value] of response.headers) {
		if (name === "set-cookie") continue;
		headers[name] = value;
	}
	const cookies = response.headers.getSetCookie();
	if (cookies.length) headers["set-cookie"] = cookies;
	res.writeHead(response.status, headers);
	if (!response.body) {
		res.end();
		return;
	}
	const reader = response.body.getReader();
	res.on("close", () => void reader.cancel().catch(() => undefined));
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!res.write(value))
				await new Promise<void>((resolve) => {
					const resume = () => {
						res.off("drain", resume);
						res.off("close", resume);
						resolve();
					};
					res.on("drain", resume);
					res.on("close", resume);
				});
			if (res.destroyed) break;
		}
	} catch {
		res.destroy();
		return;
	}
	res.end();
}
