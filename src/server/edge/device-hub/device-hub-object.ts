import { DurableObject } from "cloudflare:workers";
import type { ComputerThreadEnd } from "../../../domain/computer-thread-end";
import {
	type DeviceToHub,
	deviceToHub,
	HUB_CHANGED_MIN_GAP_MS,
	HUB_CLOSE,
	HUB_CREDIT_WINDOW,
	HUB_FIRST_BYTE_MS,
	HUB_FRAME_BYTES,
	HUB_IDLE_MS,
	HUB_MAX_CONCURRENT_READS,
	HUB_MAX_CONNECTS_PER_10_MIN,
	HUB_MAX_MESSAGE_BYTES,
	HUB_MAX_READS_PER_MINUTE,
	HUB_MAX_REPLACES_PER_10_MIN,
	HUB_MAX_RESPONSE_BYTES,
	HUB_PING_MS,
	HUB_PRESENCE_MS,
	HUB_RECONNECT_FLOOR_MS,
	READ_OPS,
	type ReadError,
	readArgs,
} from "../../../domain/device-hub-protocol";

/**
 * One computer's standing connection (docs/design/local-first-chats.md 3.5).
 * A hibernatable WebSocket Durable Object keyed by device id:
 *
 * - ONE socket per computer (a new connection replaces the old: close 4000);
 * - the runtime answers the computer's "ping" without running this class, so an
 *   idle connection costs no duration and no request;
 * - presence reaches the database only on a change (online, capabilities, the
 *   sealing key) or every `HUB_PRESENCE_MS`, which is also the periodic
 *   revocation check; a close is written after a grace period so a network
 *   blip does not flap the web list;
 * - the server's push (`notify`) is a frame to the socket: no polling, no
 *   database read;
 * - a live read is a request frame; the computer's data frames are streamed to
 *   the viewer with a credit window, and the stream always ends with an
 *   explicit `end` or `error` line.
 *
 * The edge Worker authenticates before anything reaches this object (the
 * device identity on connect, the edge's signature on a read); the object
 * re-checks what it can (single-use nonce, rate, concurrency, sizes).
 */
export type DeviceHubOps = {
	/** Records presence; false when the computer was revoked (the hub closes the socket). */
	present(
		userId: string,
		deviceId: string,
		input: {
			running: number;
			name?: string;
			platform?: string;
			version?: string;
			capabilities?: Record<string, unknown>;
			publicKey?: string;
		},
	): Promise<boolean>;
	/** The computer is gone (no socket for the grace period). */
	offline(userId: string, deviceId: string): Promise<void>;
	/** A chat on this computer changed: the user's open pages are told (no content, the chat id only). */
	changed?(userId: string, chatId: string): Promise<void>;
	/** A thread only this computer knows ended: the person's phones are told. */
	ended?(
		userId: string,
		deviceId: string,
		chatId: string,
		end: ComputerThreadEnd,
	): Promise<void>;
};

/** How long a closed socket may stay closed before the database says offline. */
export const HUB_OFFLINE_GRACE_MS = 30_000;
const NONCE_TABLE =
	"create table if not exists read_nonce(nonce text primary key, expires_at integer not null)";

type Attachment = {
	cid: string;
	userId: string;
	deviceId: string;
	connectedAt: number;
};

type Pending = {
	reqId: string;
	cid: string;
	writer: WritableStreamDefaultWriter<Uint8Array>;
	bytes: number;
	timer: ReturnType<typeof setTimeout> | undefined;
	finished: boolean;
	/** When the request went to the computer, and when its first data came back. */
	sentAt: number;
	firstAt?: number;
};

const encoder = new TextEncoder();
const line = (value: unknown) => encoder.encode(`${JSON.stringify(value)}\n`);

type Written = {
	at: number;
	caps: string;
	key: string;
	name: string;
};

type Offering = Parameters<DeviceHubOps["present"]>[2];
/** Whether the database would hold the same logins and key after either (a report without them changes neither). */
const sameOffer = (latest: Offering, wrote: Offering) =>
	(!latest.capabilities ||
		JSON.stringify(latest.capabilities) ===
			JSON.stringify(wrote.capabilities)) &&
	(!latest.publicKey || latest.publicKey === wrote.publicKey);

export abstract class DeviceHubObject<
	Env = unknown,
> extends DurableObject<Env> {
	protected abstract ops(): DeviceHubOps;
	protected now() {
		return Date.now();
	}
	/** Timers; a test shortens them. */
	protected timing = {
		firstByteMs: HUB_FIRST_BYTE_MS,
		idleMs: HUB_IDLE_MS,
		/** The longest a viewer may hold one frame unread before its stream is dropped (it resyncs). */
		viewerStallMs: HUB_IDLE_MS,
		maxResponseBytes: HUB_MAX_RESPONSE_BYTES,
		offlineGraceMs: HUB_OFFLINE_GRACE_MS,
		presenceWriteMs: HUB_PRESENCE_MS - 15_000,
		/** Once a connection bound is hit, one more is still let in this often. */
		reconnectFloorMs: HUB_RECONNECT_FLOOR_MS,
	};
	/** Counters tests read (what the hub did, not what it was told). */
	protected stats = { messages: 0, dbPresent: 0, dbOffline: 0 };

	private readonly pending = new Map<string, Pending>();
	private readonly readTimes: number[] = [];

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		// Answered by the runtime without waking this class: no duration, no billed request.
		ctx.setWebSocketAutoResponse(
			new WebSocketRequestResponsePair("ping", "pong"),
		);
		ctx.storage.sql.exec(NONCE_TABLE);
	}

	private sockets() {
		return this.ctx.getWebSockets("device");
	}

	private current() {
		const cid = this.ctx.storage.kv.get<string>("cid");
		return this.sockets().find(
			(socket) =>
				(socket.deserializeAttachment() as Attachment | null)?.cid === cid,
		);
	}

	private attachment(socket: WebSocket) {
		return socket.deserializeAttachment() as Attachment | null;
	}

	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		if (request.headers.get("upgrade")?.toLowerCase() === "websocket")
			return this.connect(request);
		if (request.method === "POST" && url.pathname.endsWith("/read"))
			return this.read(request);
		if (request.method === "POST" && url.pathname.endsWith("/notify"))
			return this.notify(request);
		if (request.method === "POST" && url.pathname.endsWith("/revoke"))
			return this.revoke();
		if (url.pathname.endsWith("/state")) return this.state();
		return new Response(null, { status: 404 });
	}

	// ---- connection ---------------------------------------------------------------------------

	private connect(request: Request): Response {
		const userId = request.headers.get("x-hub-user");
		const deviceId = request.headers.get("x-hub-device");
		if (!userId || !deviceId) return new Response(null, { status: 400 });
		const now = this.now();
		// Two bounds, so a flapping laptop (or whoever holds the identity) cannot
		// shut the real app out: a connection that replaces a live one has its own,
		// higher bound; plain reconnects have the first. Refused attempts are never
		// recorded, and past a bound one connection per floor is still let in.
		const replacing = this.sockets().length > 0;
		const key = replacing ? "replaces" : "connects";
		const limit = replacing
			? HUB_MAX_REPLACES_PER_10_MIN
			: HUB_MAX_CONNECTS_PER_10_MIN;
		const recent = (this.ctx.storage.kv.get<number[]>(key) ?? []).filter(
			(at) => now - at < 10 * 60_000,
		);
		if (recent.length >= limit) {
			const last = this.ctx.storage.kv.get<number>("lastConnect") ?? 0;
			if (now - last < this.timing.reconnectFloorMs)
				return new Response(null, { status: 429 });
		}
		recent.push(now);
		this.ctx.storage.kv.put(key, recent);
		this.ctx.storage.kv.put("lastConnect", now);
		// One connection per computer: the new one replaces the old. The old
		// one's requests fail with its own close (its connection id is not current).
		for (const old of this.sockets()) {
			try {
				old.close(HUB_CLOSE.replaced, "replaced");
			} catch {}
		}
		const cid = crypto.randomUUID();
		this.ctx.storage.kv.put("cid", cid);
		this.ctx.storage.kv.put("identity", { u: userId, d: deviceId });
		const pair = new WebSocketPair();
		const client = pair[0];
		const server = pair[1];
		this.ctx.acceptWebSocket(server, ["device"]);
		server.serializeAttachment({
			cid,
			userId,
			deviceId,
			connectedAt: now,
		} satisfies Attachment);
		// A new connection cancels a pending "offline" write.
		void this.ctx.storage.deleteAlarm();
		server.send(
			JSON.stringify({
				t: "hello_ack",
				window: HUB_CREDIT_WINDOW,
				frameBytes: HUB_FRAME_BYTES,
				pingMs: HUB_PING_MS,
				presenceMs: HUB_PRESENCE_MS,
				ops: [...READ_OPS],
			}),
		);
		return new Response(null, { status: 101, webSocket: client });
	}

	async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
		this.stats.messages++;
		if (typeof message !== "string")
			return this.drop(socket, HUB_CLOSE.badFrame, "text frames only");
		if (message.length > HUB_MAX_MESSAGE_BYTES)
			return this.drop(socket, HUB_CLOSE.tooLarge, "frame too large");
		let frame: DeviceToHub;
		try {
			frame = deviceToHub.parse(JSON.parse(message));
		} catch {
			return this.drop(socket, HUB_CLOSE.badFrame, "bad frame");
		}
		const attached = this.attachment(socket);
		if (!attached) return this.drop(socket, HUB_CLOSE.badFrame, "no identity");
		if (frame.t === "hello" || frame.t === "presence")
			return this.presence(socket, attached, frame);
		if (frame.t === "changed") {
			await Promise.all([
				this.changed(attached, frame.chatId),
				frame.ended && this.ended(attached, frame.chatId, frame.ended),
			]);
			return;
		}
		const pending = this.pending.get(frame.reqId);
		// A frame for a request this connection does not own (or one already
		// finished) is ignored, never trusted.
		if (!pending || pending.cid !== attached.cid) return;
		if (frame.t === "hold") return this.arm(pending, frame.ms, "slow-computer");
		if (frame.t === "chunk") return this.chunk(socket, pending, frame.data);
		if (frame.t === "end") {
			const at = this.now();
			return this.finish(pending, {
				t: "end",
				ms: {
					...(frame.ms !== undefined ? { computer: frame.ms } : {}),
					first: (pending.firstAt ?? at) - pending.sentAt,
					total: at - pending.sentAt,
				},
			});
		}
		return this.finish(pending, { t: "error", code: frame.code });
	}

	private drop(socket: WebSocket, code: number, reason: string) {
		try {
			socket.close(code, reason);
		} catch {}
	}

	/** A computer's "chat changed" notice, passed on at most once per chat per gap; never a read of the database. */
	private readonly noticed = new Map<string, number>();
	private async changed(attached: Attachment, chatId: string) {
		const now = this.now();
		const last = this.noticed.get(chatId) ?? 0;
		if (now - last < HUB_CHANGED_MIN_GAP_MS) return;
		if (this.noticed.size > 200) this.noticed.clear();
		this.noticed.set(chatId, now);
		try {
			await this.ops().changed?.(attached.userId, chatId);
		} catch {
			// A notice lost: the page's own short poll covers a running chat.
		}
	}

	/** A turn's end is said even right behind a change; a second one that fast is no turn. */
	private readonly told = new Map<string, number>();
	private async ended(
		attached: Attachment,
		chatId: string,
		end: ComputerThreadEnd,
	) {
		const now = this.now();
		if (now - (this.told.get(chatId) ?? 0) < HUB_CHANGED_MIN_GAP_MS) return;
		if (this.told.size > 200) this.told.clear();
		this.told.set(chatId, now);
		try {
			await this.ops().ended?.(attached.userId, attached.deviceId, chatId, end);
		} catch (error) {
			console.warn("Phones were not told a computer's thread ended.", {
				chatId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	private async presence(
		socket: WebSocket,
		attached: Attachment,
		frame: Extract<DeviceToHub, { t: "hello" | "presence" }>,
	) {
		const now = this.now();
		const written = this.ctx.storage.kv.get<Written>("written");
		const online = this.ctx.storage.kv.get<boolean>("dbOnline") ?? false;
		const caps = frame.capabilities ? JSON.stringify(frame.capabilities) : "";
		const key = frame.publicKey ?? "";
		const name =
			frame.t === "hello" ? (frame.name ?? "") : (written?.name ?? "");
		const changed =
			!online ||
			(frame.t === "hello" && name !== (written?.name ?? "")) ||
			(caps !== "" && caps !== written?.caps) ||
			(key !== "" && key !== written?.key);
		const due = !written || now - written.at >= this.timing.presenceWriteMs;
		let offering: Offering = {
			running: frame.running,
			...(frame.t === "hello" && frame.name ? { name: frame.name } : {}),
			...(frame.t === "hello" && frame.platform
				? { platform: frame.platform }
				: {}),
			...(frame.t === "hello" && frame.version
				? { version: frame.version }
				: {}),
			...(frame.capabilities ? { capabilities: frame.capabilities } : {}),
			...(frame.publicKey ? { publicKey: frame.publicKey } : {}),
		};
		// Kept so a late "offline" write that lost a race with a newer connection can be repaired.
		this.ctx.storage.kv.put("offering", offering);
		if (!changed && !due) return;
		let active = false;
		try {
			// Reports are written side by side, so an older one can land last (the
			// hello, before the computer found its Claude Code sign-in). Whoever
			// lands and finds a newer report writes that one again.
			for (;;) {
				this.stats.dbPresent++;
				active = await this.ops().present(
					attached.userId,
					attached.deviceId,
					offering,
				);
				const latest =
					this.ctx.storage.kv.get<typeof offering>("offering") ?? offering;
				if (!active || sameOffer(latest, offering)) break;
				offering = latest;
			}
		} catch {
			// The database is unreachable: keep the socket (pushes still work) and
			// try the write again at the next presence.
			return;
		}
		if (!active) {
			this.ctx.storage.kv.put("dbOnline", false);
			this.drop(socket, HUB_CLOSE.revoked, "revoked");
			return;
		}
		this.ctx.storage.kv.put("dbOnline", true);
		this.ctx.storage.kv.put("written", {
			at: now,
			caps: offering.capabilities
				? JSON.stringify(offering.capabilities)
				: (written?.caps ?? ""),
			key: offering.publicKey ?? written?.key ?? "",
			name,
		} satisfies Written);
	}

	async webSocketClose(socket: WebSocket, code: number) {
		const attached = this.attachment(socket);
		// Fail this connection's requests first; a peer's abnormal close (1006)
		// is not a code we may echo back.
		if (attached)
			for (const pending of [...this.pending.values()])
				if (pending.cid === attached.cid)
					this.finish(pending, { t: "error", code: "device-disconnected" });
		try {
			socket.close(
				code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000,
				"closing",
			);
		} catch {}
		// The database learns of it after a grace period, unless the computer is
		// back by then (a replaced connection keeps its place at once).
		if (
			attached &&
			attached.cid === this.ctx.storage.kv.get<string>("cid") &&
			this.ctx.storage.kv.get<boolean>("dbOnline")
		)
			await this.ctx.storage.setAlarm(this.now() + this.timing.offlineGraceMs);
	}

	async webSocketError(socket: WebSocket) {
		this.drop(socket, HUB_CLOSE.normal, "error");
	}

	async alarm() {
		if (this.current()) return;
		const identity = this.ctx.storage.kv.get<{ u: string; d: string }>(
			"identity",
		);
		if (!identity || !this.ctx.storage.kv.get<boolean>("dbOnline")) return;
		this.stats.dbOffline++;
		try {
			await this.ops().offline(identity.u, identity.d);
			this.ctx.storage.kv.put("dbOnline", false);
			// The computer came back while this write was on its way (its hello saw
			// "online" and wrote nothing): the stale write must not stand. Say online again.
			if (this.current()) await this.repairPresence(identity);
		} catch {
			await this.ctx.storage.setAlarm(
				this.now() + this.timing.offlineGraceMs * 2,
			);
		}
	}

	private async repairPresence(identity: { u: string; d: string }) {
		const offering =
			this.ctx.storage.kv.get<Parameters<DeviceHubOps["present"]>[2]>(
				"offering",
			);
		if (!offering) return;
		this.stats.dbPresent++;
		const active = await this.ops().present(identity.u, identity.d, offering);
		if (!active) {
			for (const socket of this.sockets())
				this.drop(socket, HUB_CLOSE.revoked, "revoked");
			return;
		}
		this.ctx.storage.kv.put("dbOnline", true);
		const written = this.ctx.storage.kv.get<Written>("written");
		this.ctx.storage.kv.put("written", {
			at: this.now(),
			caps: written?.caps ?? "",
			key: written?.key ?? "",
			name: written?.name ?? "",
		} satisfies Written);
	}

	// ---- push ---------------------------------------------------------------------------------

	private async notify(request: Request) {
		const body = (await request.json().catch(() => null)) as {
			why?: string;
		} | null;
		const why =
			body?.why === "inbox" || body?.why === "settings" ? body.why : "turn";
		const socket = this.current();
		if (!socket) return Response.json({ delivered: false });
		try {
			socket.send(JSON.stringify({ t: "wake", why }));
			return Response.json({ delivered: true });
		} catch {
			return Response.json({ delivered: false });
		}
	}

	private revoke() {
		for (const socket of this.sockets()) {
			try {
				socket.send(JSON.stringify({ t: "bye", why: "revoked" }));
			} catch {}
			this.drop(socket, HUB_CLOSE.revoked, "revoked");
		}
		return Response.json({ closed: true });
	}

	private state() {
		const socket = this.current();
		const attached = socket ? this.attachment(socket) : null;
		const ping = socket
			? this.ctx.getWebSocketAutoResponseTimestamp(socket)
			: null;
		return Response.json({
			online: Boolean(socket),
			connectedAt: attached?.connectedAt ?? null,
			lastPingAgeMs: ping ? this.now() - ping.getTime() : null,
			reads: this.pending.size,
			dbOnline: this.ctx.storage.kv.get<boolean>("dbOnline") ?? false,
			messages: this.stats.messages,
			dbPresent: this.stats.dbPresent,
			dbOffline: this.stats.dbOffline,
		});
	}

	// ---- live reads ---------------------------------------------------------------------------

	private consumeNonce(nonce: string, expiresAt: number) {
		const now = this.now();
		this.ctx.storage.sql.exec(
			"delete from read_nonce where expires_at < ?",
			now,
		);
		const known = this.ctx.storage.sql
			.exec("select 1 from read_nonce where nonce = ?", nonce)
			.toArray();
		if (known.length > 0) return false;
		this.ctx.storage.sql.exec(
			"insert into read_nonce(nonce, expires_at) values (?, ?)",
			nonce,
			expiresAt + 60_000,
		);
		return true;
	}

	private refuse(status: number, code: ReadError) {
		return Response.json({ error: code }, { status });
	}

	private async read(request: Request): Promise<Response> {
		const body = (await request.json().catch(() => null)) as {
			envelope?: string;
			args?: unknown;
			nonce?: string;
			expiresAt?: number;
		} | null;
		const args = readArgs.safeParse(body?.args ?? {});
		if (
			!body ||
			typeof body.envelope !== "string" ||
			typeof body.nonce !== "string" ||
			typeof body.expiresAt !== "number" ||
			!args.success
		)
			return this.refuse(400, "bad-request");
		const socket = this.current();
		if (!socket) return this.refuse(404, "computer-off");
		const now = this.now();
		while (this.readTimes.length && now - (this.readTimes[0] ?? 0) > 60_000)
			this.readTimes.shift();
		if (this.readTimes.length >= HUB_MAX_READS_PER_MINUTE)
			return this.refuse(429, "rate-limited");
		if (this.pending.size >= HUB_MAX_CONCURRENT_READS)
			return this.refuse(429, "busy");
		if (!this.consumeNonce(body.nonce, body.expiresAt))
			return this.refuse(409, "replayed");
		this.readTimes.push(now);
		const attached = this.attachment(socket);
		if (!attached) return this.refuse(404, "computer-off");
		const reqId = crypto.randomUUID();
		const { readable, writable } = new TransformStream<
			Uint8Array,
			Uint8Array
		>();
		const writer = writable.getWriter();
		const pending: Pending = {
			reqId,
			cid: attached.cid,
			writer,
			bytes: 0,
			timer: undefined,
			finished: false,
			sentAt: now,
		};
		this.pending.set(reqId, pending);
		this.arm(pending, this.timing.firstByteMs, "slow-computer");
		// The viewer went away: tell the computer to stop.
		writer.closed.catch(() => {
			if (pending.finished) return;
			this.sendCancel(pending);
			this.forget(pending);
		});
		try {
			socket.send(
				JSON.stringify({
					t: "req",
					reqId,
					envelope: body.envelope,
					args: args.data,
					window: HUB_CREDIT_WINDOW,
				}),
			);
		} catch {
			this.pending.delete(reqId);
			clearTimeout(pending.timer);
			return this.refuse(404, "computer-off");
		}
		return new Response(readable, {
			headers: {
				"content-type": "application/x-ndjson",
				"cache-control": "no-store",
				"x-accel-buffering": "no",
			},
		});
	}

	private arm(pending: Pending, ms: number, code: ReadError) {
		clearTimeout(pending.timer);
		pending.timer = setTimeout(() => {
			this.sendCancel(pending);
			this.finish(pending, { t: "error", code });
		}, ms);
	}

	/** Tells the computer to stop a request (the viewer left, a limit was hit, a timer ran out). */
	private sendCancel(pending: Pending) {
		const socket = this.sockets().find(
			(candidate) => this.attachment(candidate)?.cid === pending.cid,
		);
		try {
			socket?.send(JSON.stringify({ t: "cancel", reqId: pending.reqId }));
		} catch {}
	}

	private forget(pending: Pending) {
		pending.finished = true;
		clearTimeout(pending.timer);
		this.pending.delete(pending.reqId);
	}

	private async chunk(socket: WebSocket, pending: Pending, data: string) {
		pending.firstAt ??= this.now();
		const bytes = encoder.encode(data);
		pending.bytes += bytes.length;
		if (
			bytes.length > HUB_FRAME_BYTES ||
			pending.bytes > this.timing.maxResponseBytes
		) {
			this.sendCancel(pending);
			return this.finish(pending, { t: "error", code: "too-large" });
		}
		// While a frame waits for the viewer, the clock that runs is the viewer's,
		// not the computer's: a slow reader is dropped (and resyncs), it is not
		// reported as an idle computer.
		clearTimeout(pending.timer);
		let stallTimer: ReturnType<typeof setTimeout> | undefined;
		const stalled = new Promise<"stalled">((resolve) => {
			stallTimer = setTimeout(
				() => resolve("stalled"),
				this.timing.viewerStallMs,
			);
		});
		try {
			// Resolves only as the viewer reads: this is the backpressure point.
			const outcome = await Promise.race([
				pending.writer.write(bytes).then(() => "wrote" as const),
				stalled,
			]);
			clearTimeout(stallTimer);
			if (outcome === "stalled") {
				this.sendCancel(pending);
				return this.finish(pending, { t: "error", code: "slow-viewer" });
			}
		} catch {
			clearTimeout(stallTimer);
			return; // The viewer left; its close handler cancelled the request.
		}
		if (pending.finished) return;
		this.arm(pending, this.timing.idleMs, "idle");
		try {
			socket.send(JSON.stringify({ t: "credit", reqId: pending.reqId, n: 1 }));
		} catch {}
	}

	/** Writes the terminal line and closes the viewer's stream; always removes the request. */
	private finish(
		pending: Pending,
		terminal:
			| { t: "end"; ms?: Record<string, number> }
			| { t: "error"; code: string },
	) {
		if (pending.finished) return;
		this.forget(pending);
		const guard = setTimeout(() => {
			pending.writer.abort(new Error("viewer-stalled")).catch(() => {});
		}, 5_000);
		// The terminal line follows every queued data frame, in order.
		pending.writer
			.write(line(terminal))
			.then(() => pending.writer.close())
			.catch(() =>
				pending.writer.abort(new Error("viewer-gone")).catch(() => {}),
			)
			.finally(() => clearTimeout(guard));
	}
}
