// DeviceHub spike: one hibernatable WebSocket per computer, request relay with
// credit-based backpressure. Not product code.
import { DurableObject } from "cloudflare:workers";

interface Env {
	HUB: DurableObjectNamespace<DeviceHub>;
	EDGE_SECRET: string;
	DEVICE_TOKEN: string;
}

const enc = new TextEncoder();
async function hmac(secret: string, data: string) {
	const key = await crypto.subtle.importKey(
		"raw",
		enc.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
	return [...new Uint8Array(sig)]
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);
		const parts = url.pathname.split("/").filter(Boolean); // /device/:id/connect | /read/:id | /stats/:id | /admin/:id/drop
		const id = parts[1];
		if (!id) return new Response("not found", { status: 404 });
		const stub = env.HUB.get(env.HUB.idFromName(id));
		if (parts[0] === "device" && parts[2] === "connect") {
			if (request.headers.get("authorization") !== `Bearer ${env.DEVICE_TOKEN}`)
				return new Response("unauthorized", { status: 401 });
			return stub.fetch(request);
		}
		if (parts[0] === "read") {
			// The web Worker's job: authenticate the viewer (omitted), then sign an envelope the computer can verify.
			const body = await request.text();
			const exp = Date.now() + 60_000;
			const payload = JSON.stringify({ exp, user: "u1", body });
			const sig = await hmac(env.EDGE_SECRET, payload);
			return stub.fetch(
				new Request(request.url, {
					method: "POST",
					body: JSON.stringify({ payload, sig }),
					headers: { "x-mode": url.searchParams.get("mode") ?? "credit" },
				}),
			);
		}
		if (parts[0] === "stats" || parts[0] === "admin")
			return stub.fetch(request);
		return new Response("not found", { status: 404 });
	},
};

interface Pending {
	writer: WritableStreamDefaultWriter<Uint8Array>;
	firstByte: boolean;
	queuedBytes: number;
	queuedChunks: number;
	lastActivity: number;
	timer?: ReturnType<typeof setTimeout>;
	done: () => void;
}

const WINDOW = 4;
const FIRST_BYTE_MS = 10_000;
const IDLE_MS = 60_000;

export class DeviceHub extends DurableObject<Env> {
	gen = crypto.randomUUID(); // new on every (re)construction: a wake from hibernation shows as a new gen
	pending = new Map<string, Pending>();
	maxQueuedBytes = 0;
	maxQueuedChunks = 0;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		// Answered by the runtime without running this class (no wake, no duration).
		ctx.setWebSocketAutoResponse(
			new WebSocketRequestResponsePair("ping", "pong"),
		);
	}

	private bump(name: string) {
		const v = (this.ctx.storage.kv.get<number>(name) ?? 0) + 1;
		this.ctx.storage.kv.put(name, v);
	}

	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const parts = url.pathname.split("/").filter(Boolean);
		if (request.headers.get("upgrade") === "websocket") {
			// one connection per computer: a new one replaces the old
			for (const old of this.ctx.getWebSockets("device")) {
				try {
					old.close(4000, "replaced");
				} catch {}
			}
			const pair = new WebSocketPair();
			this.ctx.acceptWebSocket(pair[1], ["device"]);
			pair[1].serializeAttachment({ connectedAt: Date.now() });
			this.bump("connects");
			return new Response(null, { status: 101, webSocket: pair[0] });
		}
		if (parts[0] === "stats") {
			const sockets = this.ctx.getWebSockets("device");
			return Response.json({
				gen: this.gen,
				sockets: sockets.length,
				messagesHandled: this.ctx.storage.kv.get("messages") ?? 0,
				connects: this.ctx.storage.kv.get("connects") ?? 0,
				closes: this.ctx.storage.kv.get("closes") ?? 0,
				inflight: this.pending.size,
				maxQueuedBytes: this.maxQueuedBytes,
				maxQueuedChunks: this.maxQueuedChunks,
				lastAutoResponseAgeMs: (() => {
					const t = sockets[0]
						? this.ctx.getWebSocketAutoResponseTimestamp(sockets[0])
						: null;
					return t ? Date.now() - t.getTime() : null;
				})(),
			});
		}
		if (parts[0] === "admin" && parts[2] === "drop") {
			for (const ws of this.ctx.getWebSockets("device"))
				ws.close(1000, "server restart");
			return new Response("dropped");
		}
		if (request.method === "POST") return this.relay(request);
		return new Response("not found", { status: 404 });
	}

	private async relay(request: Request): Promise<Response> {
		const ws = this.ctx.getWebSockets("device")[0];
		if (!ws) return Response.json({ error: "device-offline" }, { status: 503 });
		const mode = request.headers.get("x-mode") ?? "credit";
		const reqId = crypto.randomUUID();
		const { readable, writable } = new TransformStream<
			Uint8Array,
			Uint8Array
		>();
		const writer = writable.getWriter();
		let resolveDone!: () => void;
		const done = new Promise<void>((r) => (resolveDone = r));
		const p: Pending = {
			writer,
			firstByte: false,
			queuedBytes: 0,
			queuedChunks: 0,
			lastActivity: Date.now(),
			done: resolveDone,
		};
		const arm = (ms: number, why: string) => {
			clearTimeout(p.timer);
			p.timer = setTimeout(() => {
				writer.abort(new Error(why)).catch(() => {});
				this.pending.delete(reqId);
				ws.send(JSON.stringify({ t: "cancel", reqId }));
				resolveDone();
			}, ms);
		};
		arm(FIRST_BYTE_MS, "device-slow");
		this.pending.set(reqId, p);
		this.bump("requests");
		ws.send(
			JSON.stringify({
				t: "req",
				reqId,
				envelope: await request.json(),
				window: mode === "credit" ? WINDOW : 1_000_000,
			}),
		);
		// the request stays open (and the DO awake) until the device ends the stream or a timeout fires
		this.ctx.waitUntil(done);
		(p as Pending & { arm: typeof arm }).arm = arm;
		return new Response(readable, {
			headers: { "content-type": "application/octet-stream", "x-req": reqId },
		});
	}

	async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
		this.bump("messages");
		if (typeof message !== "string") return;
		let f: { t: string; reqId: string; data?: string; code?: string };
		try {
			f = JSON.parse(message);
		} catch {
			return ws.close(1003, "bad frame");
		}
		const p = this.pending.get(f.reqId) as
			| (Pending & { arm?: (ms: number, why: string) => void })
			| undefined;
		if (!p) return;
		if (f.t === "chunk") {
			const bytes = enc.encode(f.data ?? "");
			p.queuedBytes += bytes.length;
			p.queuedChunks++;
			let totalBytes = 0,
				totalChunks = 0;
			for (const q of this.pending.values()) {
				totalBytes += q.queuedBytes;
				totalChunks += q.queuedChunks;
			}
			this.maxQueuedBytes = Math.max(this.maxQueuedBytes, totalBytes);
			this.maxQueuedChunks = Math.max(this.maxQueuedChunks, totalChunks);
			p.arm?.(IDLE_MS, "idle");
			await p.writer.write(bytes); // resolves only as the viewer reads: this is the backpressure point
			p.queuedBytes -= bytes.length;
			p.queuedChunks--;
			try {
				ws.send(JSON.stringify({ t: "credit", reqId: f.reqId, n: 1 }));
			} catch {}
		} else if (f.t === "end") {
			clearTimeout(p.timer);
			await p.writer.close().catch(() => {});
			this.pending.delete(f.reqId);
			p.done();
		} else if (f.t === "err") {
			clearTimeout(p.timer);
			await p.writer.abort(new Error(f.code ?? "device-error")).catch(() => {});
			this.pending.delete(f.reqId);
			p.done();
		}
	}

	async webSocketClose(ws: WebSocket, code: number) {
		this.bump("closes");
		// fail every in-flight viewer first: a peer's abnormal close (1006) is not a code we may echo
		for (const [id, p] of this.pending) {
			clearTimeout(p.timer);
			p.writer.abort(new Error("device-disconnected")).catch(() => {});
			p.done();
			this.pending.delete(id);
		}
		try {
			ws.close(
				code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000,
				"closing",
			);
		} catch {}
	}

	async webSocketError(_ws: WebSocket) {
		this.bump("errors");
	}
}
