/**
 * A minimal DevTools endpoint for ONE built-in browser page, so a tool that
 * speaks the DevTools protocol over a WebSocket (BU_CDP_WS) can drive the page
 * without the app opening `--remote-debugging-port`. Electron has no per-view
 * DevTools endpoint; this answers the browser-level calls itself (one fake page
 * target, one fake session) and forwards page-level calls to the page's own
 * debugger, after the filter below.
 *
 * Isolation, all pinned by cdp-bridge.test.ts:
 * - 127.0.0.1 only; the path holds a random 32-byte token; the Host header must
 *   be this exact address (no DNS rebinding); any Origin header is refused (a
 *   web page cannot connect); one connection at a time.
 * - It is made for one chat's turn and closed when the turn ends (the caller's
 *   job: startCdpBridge returns close()). It holds the debugger of the one page
 *   it was given and nothing else, so it cannot reach the app's window.
 * - Every address the client asks for goes through the same address policy as
 *   the agent's own tools (`checkAddress`); calls that would get around it, or
 *   read more than the page, are refused (see METHOD_TABLE).
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { EventEmitter } from "node:events";
import http from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";

/** The parts of Electron's `webContents.debugger` the bridge uses. */
export interface BridgeDebugger
	extends Pick<EventEmitter, "on" | "off" | "listenerCount"> {
	sendCommand(method: string, params?: unknown): Promise<unknown>;
}

export type BridgeAddressVerdict =
	| { ok: true; url: string }
	| { ok: false; error: string };

export type CdpBridgeOptions = {
	debugger: BridgeDebugger;
	page: { url(): string; title(): string };
	/** The built-in browser's address policy (`service.checkAddress`). */
	checkAddress(url: string): Promise<BridgeAddressVerdict>;
	browserVersion: { product: string; userAgent: string };
	/** Commands one connection may send (a turn's cap, as the agent's own tools have). */
	maxCommands?: number;
};

export type CdpBridge = {
	/** ws://127.0.0.1:<port>/<token>/devtools/browser/<id>, for BU_CDP_WS. */
	readonly wsUrl: string;
	/** http://127.0.0.1:<port>/<token>, for BU_CDP_URL. */
	readonly httpUrl: string;
	close(): Promise<void>;
};

export type MethodVerdict = "forward" | "navigate" | "ignore" | "block";

const FORWARD_DOMAINS = new Set([
	"Page",
	"Runtime",
	"DOM",
	"Input",
	"Accessibility",
	"Log",
	"DOMSnapshot",
	"Emulation",
	"Network",
	"CSS",
	"Inspector",
]);

/**
 * Methods inside a forwarded domain that are not forwarded as they are.
 * Anything in a domain that is not in FORWARD_DOMAINS (Fetch, Storage, IO,
 * Browser, Security, SystemInfo, Target at page level, ...) is blocked.
 */
const METHOD_TABLE: Record<string, MethodVerdict> = {
	// Moves go through the address policy first.
	"Page.navigate": "navigate",
	// Window focus is the person's; the page is driven without it.
	"Page.bringToFront": "ignore",
	// Would drop the page's own protections or change what leaves the machine.
	"Page.setBypassCSP": "block",
	"Page.setDownloadBehavior": "block",
	"Page.setInterceptFileChooserDialog": "block",
	"Page.close": "block",
	"Page.crash": "block",
	"Page.setDocumentContent": "block",
	// Local files would reach a site: file paths in a drag or an upload.
	"DOM.setFileInputFiles": "block",
	"Input.dispatchDragEvent": "block",
	"Input.setInterceptDrags": "block",
	// Emulation: size and focus only (what the page needs to be seen and clicked).
	"Emulation.setGeolocationOverride": "block",
	"Emulation.setUserAgentOverride": "block",
	"Emulation.setTimezoneOverride": "block",
	"Emulation.setLocaleOverride": "block",
	"Emulation.setCPUThrottlingRate": "block",
	// Network: the page's requests are the page's; only watching is allowed.
	"Network.enable": "forward",
	"Network.disable": "forward",
	"Network.getResponseBody": "forward",
};

/** Network methods not named above are all blocked (cookies, interception, headers, conditions). */
export function bridgeMethodVerdict(method: string): MethodVerdict {
	const named = METHOD_TABLE[method];
	if (named) return named;
	const domain = method.split(".")[0] ?? "";
	if (!FORWARD_DOMAINS.has(domain)) return "block";
	if (domain === "Network") return "block";
	return "forward";
}

const PROTOCOL_VERSION = "1.3";
const DEFAULT_MAX_COMMANDS = 4000;
const MAX_FRAME = 64 * 1024 * 1024;

type Request = {
	id?: unknown;
	method?: unknown;
	params?: unknown;
	sessionId?: unknown;
};

class BridgeError extends Error {
	constructor(
		message: string,
		readonly code = -32000,
	) {
		super(message);
	}
}

const refuse = (method: string) =>
	new BridgeError(`${method} is not available in the built-in browser.`);

export async function startCdpBridge(
	options: CdpBridgeOptions,
): Promise<CdpBridge> {
	const token = randomBytes(32).toString("base64url");
	const targetId = randomBytes(16).toString("hex").toUpperCase();
	const sessionId = randomBytes(16).toString("hex").toUpperCase();
	const browserContextId = randomBytes(16).toString("hex").toUpperCase();
	const maxCommands = options.maxCommands ?? DEFAULT_MAX_COMMANDS;
	const dbg = options.debugger;

	let active: WebSocket | null = null;
	let attached = false;
	let commands = 0;
	let closed = false;
	let removeListeners: (() => void) | null = null;
	/** What the client switched on, switched off again when it goes. */
	const enabled = new Set<string>();
	let emulated = false;

	const server = http.createServer();
	const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME });
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolve());
	});
	const port = (server.address() as { port: number }).port;
	const base = `/${token}`;
	const wsPath = `${base}/devtools/browser/${targetId}`;
	const hostOk = (host: string | undefined) =>
		host === `127.0.0.1:${port}` || host === `localhost:${port}`;
	const tokenOk = (path: string) => {
		const given = Buffer.from(path.split("/")[1] ?? "");
		const want = Buffer.from(token);
		return given.length === want.length && timingSafeEqual(given, want);
	};
	const targetInfo = () => ({
		targetId,
		type: "page",
		title: options.page.title(),
		url: options.page.url(),
		attached,
		canAccessOpener: false,
		browserContextId,
	});

	server.on("request", (req, res) => {
		const send = (status: number, body = "") => {
			res.writeHead(status, {
				"content-type": "application/json",
				"cache-control": "no-store",
			});
			res.end(body);
		};
		if (!hostOk(req.headers.host)) return send(403);
		if (req.headers.origin !== undefined) return send(403);
		const path = (req.url ?? "").split("?")[0] ?? "";
		if (!tokenOk(path) || !path.startsWith(`${base}/`)) return send(404);
		const rest = path.slice(base.length);
		if (rest === "/json/version")
			return send(
				200,
				JSON.stringify({
					Browser: options.browserVersion.product,
					"Protocol-Version": PROTOCOL_VERSION,
					"User-Agent": options.browserVersion.userAgent,
					webSocketDebuggerUrl: `ws://127.0.0.1:${port}${wsPath}`,
				}),
			);
		if (rest === "/json/list" || rest === "/json")
			return send(
				200,
				JSON.stringify([
					{
						id: targetId,
						type: "page",
						title: options.page.title(),
						url: options.page.url(),
						webSocketDebuggerUrl: `ws://127.0.0.1:${port}${wsPath}`,
					},
				]),
			);
		return send(404);
	});

	const reject = (socket: Duplex, status: number, text: string) => {
		socket.write(
			`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
		);
		socket.destroy();
	};
	server.on("upgrade", (req, socket, head) => {
		if (closed) return reject(socket, 503, "Unavailable");
		if (!hostOk(req.headers.host)) return reject(socket, 403, "Forbidden");
		if (req.headers.origin !== undefined)
			return reject(socket, 403, "Forbidden");
		const path = (req.url ?? "").split("?")[0] ?? "";
		if (!tokenOk(path) || path !== wsPath)
			return reject(socket, 404, "Not Found");
		if (active) return reject(socket, 409, "Conflict");
		wss.handleUpgrade(req, socket, head, (ws) => attach(ws));
	});

	function attach(ws: WebSocket) {
		active = ws;
		attached = false;
		commands = 0;
		const onMessage = (
			_event: unknown,
			method: string,
			params: unknown,
			childSession?: string,
		) => {
			// Events of a page inside the page (another session) are not ours to show.
			if (childSession || !attached) return;
			reply({ method, params, sessionId });
		};
		dbg.on("message", onMessage);
		const onDetach = () => ws.close(1001, "page detached");
		dbg.on("detach", onDetach);
		removeListeners = () => {
			dbg.off("message", onMessage);
			dbg.off("detach", onDetach);
		};
		ws.on("message", (data) => {
			void handle(ws, data);
		});
		ws.on("close", () => {
			void release(ws);
		});
		ws.on("error", () => ws.terminate());
	}

	function reply(message: unknown) {
		const ws = active;
		if (ws && ws.readyState === WebSocket.OPEN)
			ws.send(JSON.stringify(message));
	}

	async function release(ws: WebSocket) {
		if (active !== ws) return;
		removeListeners?.();
		removeListeners = null;
		attached = false;
		const undo = [...enabled].reverse();
		enabled.clear();
		const clear = emulated;
		emulated = false;
		try {
			if (clear) {
				await dbg.sendCommand("Emulation.clearDeviceMetricsOverride", {});
				await dbg.sendCommand("Emulation.setFocusEmulationEnabled", {
					enabled: false,
				});
			}
			for (const domain of undo) await dbg.sendCommand(`${domain}.disable`, {});
		} catch {
			// The page may be gone already.
		}
		active = null;
	}

	async function handle(ws: WebSocket, data: unknown) {
		let request: Request;
		try {
			request = JSON.parse(String(data)) as Request;
		} catch {
			return;
		}
		if (typeof request.id !== "number" || typeof request.method !== "string")
			return;
		const id = request.id;
		const answer = (message: Record<string, unknown>) => {
			if (ws.readyState === WebSocket.OPEN)
				ws.send(JSON.stringify({ id, ...message }));
		};
		try {
			commands += 1;
			if (commands > maxCommands)
				throw new BridgeError("Too many calls on this connection.");
			const result = await dispatch(
				request.method,
				request.params,
				request.sessionId,
			);
			answer({
				result: result ?? {},
				...(typeof request.sessionId === "string"
					? { sessionId: request.sessionId }
					: {}),
			});
		} catch (error) {
			const code = error instanceof BridgeError ? error.code : -32000;
			answer({
				error: {
					code,
					message: error instanceof Error ? error.message : String(error),
				},
				...(typeof request.sessionId === "string"
					? { sessionId: request.sessionId }
					: {}),
			});
		}
	}

	async function dispatch(
		method: string,
		rawParams: unknown,
		session: unknown,
	): Promise<unknown> {
		const params = (
			rawParams && typeof rawParams === "object" ? rawParams : {}
		) as Record<string, unknown>;
		if (session === undefined || session === "")
			return browserLevel(method, params);
		if (session !== sessionId || !attached)
			throw new BridgeError("Session with given id not found.", -32001);
		return pageLevel(method, params);
	}

	async function browserLevel(
		method: string,
		params: Record<string, unknown>,
	): Promise<unknown> {
		const known = (id: unknown) => id === targetId;
		switch (method) {
			case "Browser.getVersion":
				return {
					protocolVersion: PROTOCOL_VERSION,
					product: options.browserVersion.product,
					revision: "0",
					userAgent: options.browserVersion.userAgent,
					jsVersion: "0",
				};
			case "Target.getTargets":
				return { targetInfos: [targetInfo()] };
			case "Target.getTargetInfo":
				if (params.targetId !== undefined && !known(params.targetId))
					throw new BridgeError("No target with given id found.");
				return { targetInfo: targetInfo() };
			case "Target.setDiscoverTargets":
			case "Target.setAutoAttach":
			case "Target.activateTarget":
				return {};
			case "Target.getBrowserContexts":
				return { browserContextIds: [browserContextId] };
			case "Target.attachToTarget": {
				if (!known(params.targetId))
					throw new BridgeError("No target with given id found.");
				if (!attached) {
					// A page nobody looks at is not focused, and then ignores real key and
					// mouse events; the page thinks it has focus while the client drives it.
					emulated = true;
					await dbg
						.sendCommand("Emulation.setFocusEmulationEnabled", {
							enabled: true,
						})
						.catch(() => undefined);
					attached = true;
					reply({
						method: "Target.attachedToTarget",
						params: {
							sessionId,
							targetInfo: targetInfo(),
							waitingForDebugger: false,
						},
					});
				}
				return { sessionId };
			}
			case "Target.detachFromTarget":
				if (params.sessionId !== sessionId || !attached)
					throw new BridgeError("Session with given id not found.", -32001);
				attached = false;
				reply({
					method: "Target.detachedFromTarget",
					params: { sessionId, targetId },
				});
				return {};
			case "Target.createTarget":
				throw new BridgeError(
					"The built-in browser has one page; Target.createTarget is not available.",
				);
			case "Target.closeTarget":
			case "Browser.close":
				throw refuse(method);
			default:
				if (bridgeMethodVerdict(method) === "block") throw refuse(method);
				throw new BridgeError(
					"This call needs a session: attach to the page first.",
				);
		}
	}

	async function pageLevel(
		method: string,
		params: Record<string, unknown>,
	): Promise<unknown> {
		const verdict = bridgeMethodVerdict(method);
		if (verdict === "block") throw refuse(method);
		if (verdict === "ignore") return {};
		if (verdict === "navigate") {
			const url = params.url;
			if (typeof url !== "string" || !url)
				throw new BridgeError("Page.navigate needs a url.", -32602);
			const checked = await options.checkAddress(url);
			if (!checked.ok) throw new BridgeError(checked.error);
			return dbg.sendCommand(method, { ...params, url: checked.url });
		}
		const result = await dbg.sendCommand(method, params);
		const [domain, name] = method.split(".");
		if (domain && name === "enable") enabled.add(domain);
		if (domain && name === "disable") enabled.delete(domain);
		if (
			method === "Emulation.setDeviceMetricsOverride" ||
			method === "Emulation.setFocusEmulationEnabled"
		)
			emulated = true;
		return result;
	}

	return {
		wsUrl: `ws://127.0.0.1:${port}${wsPath}`,
		httpUrl: `http://127.0.0.1:${port}${base}`,
		async close() {
			if (closed) return;
			closed = true;
			const ws = active;
			if (ws) {
				const done = new Promise<void>((resolve) =>
					ws.once("close", () => resolve()),
				);
				ws.close(1001, "turn ended");
				const timer = setTimeout(() => ws.terminate(), 1000);
				await done;
				clearTimeout(timer);
				// `release` runs on the close event; wait for it to finish.
				while (active) await new Promise((r) => setTimeout(r, 5));
			}
			wss.close();
			await new Promise<void>((resolve) => {
				server.close(() => resolve());
				server.closeAllConnections();
			});
		},
	};
}
