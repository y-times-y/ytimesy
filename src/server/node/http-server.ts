import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, sep } from "node:path";
import { Readable } from "node:stream";
import { WebSocketServer } from "ws";
import { nodeClientSocket } from "../sockets/node-sockets";
import { slowRequest } from "./runtime-stats";
import type { UpgradeOutcome } from "./upgrade";

/** The application the HTTP server fronts: the built TanStack handler and the socket router. */
export type OriginApp = {
	fetch(request: Request): Promise<Response>;
	upgrade(request: Request): Promise<UpgradeOutcome>;
};

export type OriginHttpOptions = {
	app: OriginApp;
	/** Built client files (`.output/public`); absent means no static serving. */
	publicDir?: string;
	/**
	 * Earlier releases' client files. A hashed file under /assets/ that this
	 * release does not have is looked for here, so a page from the build users
	 * just left (or are about to reach) still finds its files across a release
	 * switch.
	 */
	publicFallbackDirs?: readonly string[];
	/**
	 * A hashed file of any release by its name under /assets/, for one that is
	 * on this server's disk in no release: the next build's, while this server
	 * still runs the old one (released-assets.ts).
	 */
	releasedAsset?: (name: string) => Promise<Uint8Array | null>;
	/** Reported by /healthz. */
	build?: string;
};

const CONTENT_TYPES: Record<string, string> = {
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".html": "text/html; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".txt": "text/plain; charset=utf-8",
	".xml": "application/xml; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".avif": "image/avif",
	".gif": "image/gif",
	".ico": "image/x-icon",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
	".wasm": "application/wasm",
	".mp4": "video/mp4",
	".webm": "video/webm",
	".map": "application/json",
};

function contentType(file: string) {
	return (
		CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream"
	);
}

/**
 * Cache headers for built files, the same rules as `public/_headers` for
 * Workers Static Assets: hashed `/assets/*` never change; Cloudflare's cache
 * in front of the tunnel then serves them without reaching this origin.
 */
export function staticCacheControl(pathname: string) {
	if (pathname.startsWith("/assets/"))
		return "public, max-age=31536000, immutable";
	if (pathname.startsWith("/thread-art/")) return "public, max-age=604800";
	return "public, max-age=3600";
}

export function createOriginHttpServer(options: OriginHttpOptions) {
	let draining = false;
	const sockets = new Set<WebSocketServer>();
	const wss = new WebSocketServer({
		noServer: true,
		handleProtocols: (protocols) =>
			protocols.has("binary") ? "binary" : false,
	});
	sockets.add(wss);

	const server: Server = createServer((req, res) => {
		void handle(req, res).catch((error) => {
			console.error("Origin request failed.", { error: String(error) });
			if (!res.headersSent) res.writeHead(500);
			res.end();
		});
	});
	// Streams (SSR, server-sent progress) legitimately outlive Node's defaults.
	server.requestTimeout = 0;
	server.headersTimeout = 30_000;
	server.keepAliveTimeout = 65_000;

	async function handle(req: IncomingMessage, res: ServerResponse) {
		const url = requestUrl(req);
		if (url.pathname === "/healthz") return healthz(req, res);
		if ((req.method === "GET" || req.method === "HEAD") && options.publicDir) {
			if (await serveStatic(options.publicDir, url.pathname, req, res)) return;
			if (url.pathname.startsWith("/assets/")) {
				for (const fallback of options.publicFallbackDirs ?? [])
					if (await serveStatic(fallback, url.pathname, req, res)) return;
				return serveReleasedAsset(url.pathname, req, res);
			}
		}
		const startedAt = performance.now();
		const response = await options.app.fetch(toRequest(req, url, res));
		// How long the app took to start answering (a stream may run on after this).
		const slow = slowRequest(
			req.method ?? "GET",
			url.pathname,
			response.status,
			Math.round(performance.now() - startedAt),
		);
		if (slow) console.warn("slow request", slow);
		await writeResponse(res, response, req.method === "HEAD");
	}

	/**
	 * The last place a hashed file is looked for, then a 404 nobody may keep.
	 * Without no-store Cloudflare kept the 404 for everyone (cf-cache-status
	 * HIT) and told browsers to keep it four hours, so one request that met the
	 * wrong server during a release left pages without styles after it.
	 */
	async function serveReleasedAsset(
		pathname: string,
		req: IncomingMessage,
		res: ServerResponse,
	) {
		const body = await options
			.releasedAsset?.(pathname.slice("/assets/".length))
			.catch((error) => {
				console.warn("A released client file could not be read.", {
					error: String(error),
				});
				return null;
			});
		const found = body ?? Buffer.from("Not found");
		res.writeHead(body ? 200 : 404, {
			"content-type": body
				? contentType(pathname)
				: "text/plain; charset=utf-8",
			"cache-control": body ? staticCacheControl(pathname) : "no-store",
			"content-length": found.byteLength,
			"x-content-type-options": "nosniff",
		});
		res.end(req.method === "HEAD" ? undefined : found);
	}

	function healthz(req: IncomingMessage, res: ServerResponse) {
		const body = JSON.stringify({
			status: draining ? "draining" : "ok",
			...(options.build ? { build: options.build } : {}),
		});
		res.writeHead(draining ? 503 : 200, {
			"content-type": "application/json",
			"cache-control": "no-store",
			"content-length": Buffer.byteLength(body),
		});
		res.end(req.method === "HEAD" ? undefined : body);
	}

	server.on("upgrade", (req, socket, head) => {
		socket.on("error", () => socket.destroy());
		const url = requestUrl(req);
		void options.app
			.upgrade(toRequest(req, url, null))
			.then((outcome) => {
				if (draining) {
					socket.end(
						"HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n",
					);
					return;
				}
				if (outcome.kind === "reject") {
					const status = outcome.response.status;
					socket.end(
						`HTTP/1.1 ${status} ${outcome.response.statusText || "Refused"}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
					);
					return;
				}
				wss.handleUpgrade(req, socket, head, (ws) => {
					outcome.bind(nodeClientSocket(ws));
				});
			})
			.catch(() => {
				socket.end(
					"HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n",
				);
			});
	});

	return {
		server,
		get draining() {
			return draining;
		},
		listen(port: number, host: string) {
			return new Promise<AddressInfo>((resolve, reject) => {
				server.once("error", reject);
				server.listen(port, host, () => {
					server.off("error", reject);
					resolve(server.address() as AddressInfo);
				});
			});
		},
		/**
		 * Stops taking connections (/healthz turns 503 so the tunnel's other
		 * connector takes over), tells open sockets to go (1001, the browser
		 * reconnects to the other node), and waits for requests in flight up to
		 * `graceMs` before cutting what is left.
		 */
		async close(graceMs = 10_000) {
			draining = true;
			const closed = new Promise<void>((resolve) =>
				server.close(() => resolve()),
			);
			server.closeIdleConnections();
			for (const client of wss.clients)
				client.close(1001, "Server restarting.");
			const timer = setTimeout(() => {
				for (const client of wss.clients) client.terminate();
				server.closeAllConnections();
			}, graceMs);
			timer.unref();
			await closed;
			clearTimeout(timer);
		},
	};
}

function requestUrl(req: IncomingMessage) {
	const forwarded = req.headers["x-forwarded-proto"];
	const protocol =
		(Array.isArray(forwarded) ? forwarded[0] : forwarded)
			?.split(",")[0]
			?.trim() ||
		("encrypted" in req.socket && req.socket.encrypted ? "https" : "http");
	return new URL(
		req.url ?? "/",
		`${protocol}://${req.headers.host ?? "localhost"}`,
	);
}

function toRequest(req: IncomingMessage, url: URL, res: ServerResponse | null) {
	const headers = new Headers();
	for (const [key, value] of Object.entries(req.headers)) {
		if (value === undefined) continue;
		if (Array.isArray(value))
			for (const item of value) headers.append(key, item);
		else headers.set(key, value);
	}
	const method = req.method ?? "GET";
	const hasBody = method !== "GET" && method !== "HEAD" && res !== null;
	const abort = new AbortController();
	res?.once("close", () => {
		if (!res.writableFinished) abort.abort();
	});
	const request = new Request(url, {
		method,
		headers,
		signal: abort.signal,
		...(hasBody
			? {
					body: Readable.toWeb(req) as unknown as ReadableStream<Uint8Array>,
					duplex: "half",
				}
			: {}),
	} as RequestInit);
	// Workers hand the app `request.cf`; through the tunnel the same facts are
	// headers (country always; region with the zone's "Add visitor location
	// headers" managed transform).
	const country = headers.get("cf-ipcountry");
	const regionCode = headers.get("cf-region-code");
	if (country || regionCode)
		Object.defineProperty(request, "cf", {
			value: {
				...(country ? { country } : {}),
				...(regionCode ? { regionCode } : {}),
			},
		});
	return request;
}

async function writeResponse(
	res: ServerResponse,
	response: Response,
	headOnly: boolean,
) {
	const headers: Record<string, string | string[]> = {};
	for (const [key, value] of response.headers) {
		if (key === "set-cookie") continue;
		headers[key] = value;
	}
	const cookies = response.headers.getSetCookie();
	if (cookies.length) headers["set-cookie"] = cookies;
	res.writeHead(response.status, response.statusText || undefined, headers);
	if (!response.body || headOnly) {
		res.end();
		await response.body?.cancel().catch(() => undefined);
		return;
	}
	const body = Readable.fromWeb(response.body as never);
	res.once("close", () => body.destroy());
	await new Promise<void>((resolve) => {
		body.on("error", () => {
			res.destroy();
			resolve();
		});
		res.once("close", () => resolve());
		body.pipe(res);
	});
}

async function serveStatic(
	root: string,
	pathname: string,
	req: IncomingMessage,
	res: ServerResponse,
) {
	if (pathname === "/" || pathname.endsWith("/")) return false;
	let decoded: string;
	try {
		decoded = decodeURIComponent(pathname);
	} catch {
		return false;
	}
	if (decoded.includes("\0") || decoded.endsWith("/_headers")) return false;
	const file = normalize(join(root, decoded));
	if (!file.startsWith(root.endsWith(sep) ? root : root + sep)) return false;
	const info = await stat(file).catch(() => null);
	if (!info?.isFile()) return false;
	const etag = `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
	const headers = {
		"content-type": contentType(file),
		"cache-control": staticCacheControl(pathname),
		etag,
		"last-modified": info.mtime.toUTCString(),
		"x-content-type-options": "nosniff",
	};
	if (req.headers["if-none-match"] === etag) {
		res.writeHead(304, headers);
		res.end();
		return true;
	}
	res.writeHead(200, { ...headers, "content-length": info.size });
	if (req.method === "HEAD") {
		res.end();
		return true;
	}
	await new Promise<void>((resolve) => {
		const stream = createReadStream(file);
		stream.on("error", () => {
			res.destroy();
			resolve();
		});
		res.once("close", () => {
			stream.destroy();
			resolve();
		});
		stream.pipe(res);
	});
	return true;
}
