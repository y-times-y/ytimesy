import {
	DEVICE_HUB_CONNECT_PATH,
	type DeviceToHub,
	HUB_LIVENESS_MS,
	HUB_PING_MS,
	HUB_PRESENCE_MS,
	type HubToDevice,
	hubToDevice,
} from "#/domain/device-hub-protocol";

/**
 * The computer's end of the standing connection to the edge's DeviceHub
 * (docs/design/local-first-chats.md 3.5): one outbound WebSocket, opened with
 * the device identity, kept alive by the computer.
 *
 * Rules from the spike (docs/design/local-first-spike.md section 4):
 * - the computer owns liveness: it pings every `pingMs` and treats anything
 *   heard (a pong or a frame) as proof; silence for `livenessMs` means the
 *   socket is dead whatever the close events say, and the connection is
 *   abandoned and reopened. It never waits for a server-initiated close to
 *   finish (a close handshake that completed on the wire but never tore the
 *   socket down was seen under `wrangler dev --local`);
 * - it closes with 1000 only: 1005, 1006 and 1015 are never sent;
 * - reconnect with full-jitter exponential backoff (0.1 s up to 30 s), reset
 *   once a connection has stayed up for a while;
 * - a connection replaced by another of the same computer (4000) or refused
 *   for authorization (4001, 4003) waits longer, so two copies of the app do
 *   not fight over the socket.
 *
 * While the socket is up the HTTP heartbeat and the claim poll rest (the hub
 * pushes and records presence); while it is down the runner falls back to
 * them (device-runner.ts).
 */
export type HubSocket = {
	send(text: string): void;
	/** Closes politely (code 1000). */
	close(): void;
	/** Drops the connection without waiting for anything. */
	terminate(): void;
	onMessage(handler: (text: string) => void): void;
	onClose(handler: (code: number) => void): void;
};
export type HubSocketFactory = (
	url: string,
	token: string,
	signal: AbortSignal,
) => Promise<HubSocket>;

/** The runtime's WebSocket (Node 22+, Electron's Node), with the identity as the bearer. */
export const runtimeHubSocket: HubSocketFactory = (url, token, signal) =>
	new Promise((resolve, reject) => {
		const socket = new (
			WebSocket as unknown as new (
				url: string,
				options: unknown,
			) => WebSocket
		)(url.replace(/^http/, "ws"), {
			headers: { authorization: `Bearer ${token}` },
		});
		const messages: ((text: string) => void)[] = [];
		const closes: ((code: number) => void)[] = [];
		let opened = false;
		const abort = () => {
			try {
				socket.close(1000);
			} catch {}
			reject(new Error("aborted"));
		};
		if (signal.aborted) abort();
		else signal.addEventListener("abort", abort, { once: true });
		socket.addEventListener("open", () => {
			opened = true;
			signal.removeEventListener("abort", abort);
			resolve({
				send: (text) => socket.send(text),
				close: () => {
					try {
						socket.close(1000);
					} catch {}
				},
				terminate: () => {
					try {
						socket.close(1000);
					} catch {}
				},
				onMessage: (handler) => messages.push(handler),
				onClose: (handler) => closes.push(handler),
			});
		});
		socket.addEventListener("message", (event) => {
			if (typeof event.data === "string")
				for (const handler of messages) handler(event.data);
		});
		socket.addEventListener("close", (event) => {
			signal.removeEventListener("abort", abort);
			if (!opened) reject(new Error("closed before opening"));
			for (const handler of closes) handler((event as CloseEvent).code);
		});
		socket.addEventListener("error", () => {
			if (!opened) reject(new Error("socket failed"));
		});
	});

export type DeviceHubClientOptions = {
	readonly edgeUrl: string;
	readonly identity: string;
	readonly socket?: HubSocketFactory;
	/** What to tell the hub at connect (running count, name, capabilities, sealing key). */
	readonly hello: () => Extract<DeviceToHub, { t: "hello" }>;
	readonly presence: () => Extract<DeviceToHub, { t: "presence" }>;
	readonly onFrame: (frame: HubToDevice) => void;
	/** The connection is up (hello sent) or down. */
	readonly onUp?: () => void;
	readonly onDown?: (code: number | null) => void;
	/** The hub could not be reached: once per run of refusals (not per retry), until a connection is up again. */
	readonly onUnavailable?: () => void;
	readonly pingMs?: number;
	readonly livenessMs?: number;
	readonly presenceMs?: number;
	readonly backoff?: { minMs: number; maxMs: number };
	/** A connection that stayed up this long resets the backoff. */
	readonly stableMs?: number;
	readonly random?: () => number;
};

const REPLACED = 4000;
const REVOKED = 4003;
const UNAUTHORIZED = 4001;

export class DeviceHubClient {
	private stopped = true;
	private up = false;
	private current: { socket: HubSocket; abandon: () => void } | null = null;
	private controller = new AbortController();
	private failures = 0;
	/** Opens refused in a row (the socket never opened); a refused hub is retried at a growing floor, not at the jitter's low end. */
	private refusals = 0;
	private loop: Promise<void> | null = null;
	private wakeBackoff: (() => void) | null = null;
	/** How many times a connection was abandoned for silence (tests, diagnostics). */
	livenessFailures = 0;
	connects = 0;

	constructor(private readonly options: DeviceHubClientOptions) {}

	get connected() {
		return this.up;
	}

	start() {
		if (!this.stopped) return;
		this.stopped = false;
		this.controller = new AbortController();
		this.loop = this.run();
	}

	async stop() {
		this.stopped = true;
		this.controller.abort();
		this.current?.abandon();
		this.wakeBackoff?.();
		await this.loop?.catch(() => undefined);
	}

	/** Sends a frame if connected; false when the socket is down. */
	send(frame: DeviceToHub) {
		if (!this.up || !this.current) return false;
		try {
			this.current.socket.send(JSON.stringify(frame));
			return true;
		} catch {
			return false;
		}
	}

	/** The computer's offering changed: tell the hub now. */
	sendPresence() {
		return this.send(this.options.presence());
	}

	/** Drops and reopens (tests: a connection the platform lost silently). */
	drop() {
		this.current?.abandon();
	}

	private delayAfterFailure() {
		const { minMs, maxMs } = this.options.backoff ?? {
			minMs: 100,
			maxMs: 30_000,
		};
		const ceiling = Math.min(maxMs, minMs * 2 ** Math.min(this.failures, 20));
		// Full jitter: anywhere from 0 to the ceiling (at least a little, never a spin).
		return Math.max(
			Math.min(minMs, 50),
			Math.floor((this.options.random ?? Math.random)() * ceiling),
		);
	}

	/** 1 s, 2 s, 4 s ... up to the backoff's cap, plus up to a quarter more. */
	private delayAfterRefusal() {
		const { maxMs } = this.options.backoff ?? { maxMs: 30_000 };
		const floor = Math.min(maxMs, 1_000 * 2 ** Math.min(this.refusals - 1, 10));
		return (
			floor + Math.floor((this.options.random ?? Math.random)() * floor * 0.25)
		);
	}

	private async sleep(ms: number) {
		await new Promise<void>((resolve) => {
			const timer = setTimeout(done, ms);
			this.wakeBackoff = done;
			function done() {
				clearTimeout(timer);
				resolve();
			}
		});
		this.wakeBackoff = null;
	}

	private async run() {
		while (!this.stopped) {
			const startedAt = Date.now();
			let code: number | null = null;
			let refused = false;
			try {
				code = await this.session();
				this.refusals = 0;
			} catch {
				code = null;
				refused = true;
			}
			if (this.stopped) return;
			if (refused) {
				if (this.refusals++ === 0) this.options.onUnavailable?.();
			}
			const lived = Date.now() - startedAt;
			if (lived >= (this.options.stableMs ?? 10_000)) this.failures = 0;
			else this.failures++;
			if (code === REPLACED) await this.sleep(5_000 + this.delayAfterFailure());
			else if (code === REVOKED || code === UNAUTHORIZED)
				await this.sleep(60_000);
			else if (refused) await this.sleep(this.delayAfterRefusal());
			else await this.sleep(this.delayAfterFailure());
		}
	}

	/** One connection, from open to its end; resolves with the close code (null: abandoned or failed to open). */
	private async session(): Promise<number | null> {
		const url = new URL(DEVICE_HUB_CONNECT_PATH, this.options.edgeUrl).href;
		const factory = this.options.socket ?? runtimeHubSocket;
		const socket = await factory(
			url,
			this.options.identity,
			this.controller.signal,
		);
		this.connects++;
		const pingMs = this.options.pingMs ?? HUB_PING_MS;
		const livenessMs = this.options.livenessMs ?? HUB_LIVENESS_MS;
		return new Promise<number | null>((resolve) => {
			let lastHeard = Date.now();
			let ended = false;
			const timers: ReturnType<typeof setInterval>[] = [];
			const end = (code: number | null) => {
				if (ended) return;
				ended = true;
				for (const timer of timers) clearInterval(timer);
				if (this.current?.socket === socket) this.current = null;
				const wasUp = this.up;
				this.up = false;
				try {
					socket.terminate();
				} catch {}
				if (wasUp) this.options.onDown?.(code);
				resolve(code);
			};
			this.current = { socket, abandon: () => end(null) };
			socket.onMessage((text) => {
				lastHeard = Date.now();
				if (text === "pong") return;
				let frame: HubToDevice;
				try {
					frame = hubToDevice.parse(JSON.parse(text));
				} catch {
					return;
				}
				if (frame.t === "bye") return end(null);
				this.options.onFrame(frame);
			});
			socket.onClose((code) => end(code));
			// Liveness: the computer's own watchdog, not the platform's close events.
			timers.push(
				setInterval(() => {
					if (ended) return;
					if (Date.now() - lastHeard > livenessMs) {
						this.livenessFailures++;
						end(null);
						return;
					}
					try {
						socket.send("ping");
					} catch {
						end(null);
					}
				}, pingMs),
			);
			timers.push(
				setInterval(() => {
					if (!ended) this.sendPresence();
				}, this.options.presenceMs ?? HUB_PRESENCE_MS),
			);
			try {
				socket.send(JSON.stringify(this.options.hello()));
			} catch {
				return end(null);
			}
			this.up = true;
			this.options.onUp?.();
		});
	}
}
