import {
	base64ToBytes,
	TURN_BOX_TUNNEL_MAX_BODY_CHARS,
	TURN_BOX_TUNNEL_WINDOW,
	type TunnelEdgeFrame,
	type TunnelRequestFrame,
	tunnelEdgeFrame,
} from "#/domain/turn-box-tunnel";

/**
 * The box end of a socket's tunnel (domain/turn-box-tunnel.ts): a `fetch`
 * whose requests travel as frames on the box's Worker socket, so a call costs
 * no billed Worker request. The Response it returns streams: chunks are
 * numbered and checked, and the box tells the edge how many it consumed, so
 * a slow reader slows the upstream instead of filling memory.
 */

/** The socket closed under a call. Its message matches isCutConnection, so a step retries it like a cut HTTP connection. */
export class TunnelClosed extends Error {
	constructor() {
		super("network connection lost (the box socket closed)");
		this.name = "TunnelClosed";
	}
}

type Call = {
	readonly resolve: (response: Response) => void;
	readonly reject: (error: unknown) => void;
	readonly signal?: AbortSignal | null;
	readonly onAbort: () => void;
	headed: boolean;
	queue: Uint8Array[];
	received: number;
	consumed: number;
	acked: number;
	ended: boolean;
	error: unknown;
	wake: (() => void) | null;
};

const NO_BODY = new Set([204, 205, 304]);

export class TunnelClient {
	private readonly calls = new Map<string, Call>();
	private counter = 0;
	private down = false;

	constructor(private readonly send: (text: string) => void) {}

	get inFlight() {
		return this.calls.size;
	}

	get isClosed() {
		return this.down;
	}

	/** Whether `fetch` can carry this request (a string body that fits one frame, nothing already compressed). */
	canCarry(init: RequestInit | undefined) {
		if (this.down) return false;
		const body = init?.body;
		if (body !== undefined && body !== null) {
			if (typeof body !== "string") return false;
			if (body.length > TURN_BOX_TUNNEL_MAX_BODY_CHARS) return false;
		}
		const headers = new Headers(init?.headers);
		return !headers.get("content-encoding");
	}

	readonly fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
		new Promise<Response>((resolve, reject) => {
			if (this.down) return reject(new TunnelClosed());
			const url = new URL(
				typeof input === "string" || input instanceof URL ? input : input.url,
			);
			const signal = init?.signal;
			if (signal?.aborted) return reject(abortError(signal));
			const headers: Record<string, string> = {};
			new Headers(init?.headers).forEach((value, name) => {
				headers[name] = value;
			});
			const id = String(++this.counter);
			const call: Call = {
				resolve,
				reject,
				signal,
				onAbort: () => {
					this.write({ t: "req-cancel", id });
					this.finish(id, abortError(signal));
				},
				headed: false,
				queue: [],
				received: 0,
				consumed: 0,
				acked: 0,
				ended: false,
				error: undefined,
				wake: null,
			};
			this.calls.set(id, call);
			signal?.addEventListener("abort", call.onAbort, { once: true });
			const frame: TunnelRequestFrame = {
				t: "req",
				id,
				path: `${url.pathname}${url.search}`,
				headers,
				...(typeof init?.body === "string" ? { body: init.body } : {}),
			};
			try {
				this.send(JSON.stringify(frame));
			} catch {
				this.finish(id, new TunnelClosed());
			}
		})) as typeof fetch;

	private write(frame: Record<string, unknown>) {
		try {
			this.send(JSON.stringify(frame));
		} catch {
			// The socket is gone: closed() settles every call.
		}
	}

	/** Ends a call with an error (before its head: the fetch rejects; after: its body errors). */
	private finish(id: string, error: unknown) {
		const call = this.calls.get(id);
		if (!call) return;
		call.signal?.removeEventListener("abort", call.onAbort);
		this.calls.delete(id);
		if (call.headed) {
			call.error = error;
			call.wake?.();
		} else call.reject(error);
	}

	/** One socket message; true when it was a tunnel frame. */
	handle(data: string): boolean {
		let frame: TunnelEdgeFrame;
		try {
			frame = tunnelEdgeFrame.parse(JSON.parse(data));
		} catch {
			return false;
		}
		const call = this.calls.get(frame.id);
		if (!call) return true;
		if (frame.t === "res-head") {
			call.headed = true;
			call.resolve(this.response(frame.id, call, frame));
		} else if (frame.t === "res-chunk") {
			if (frame.n !== call.received + 1) {
				// A gap would corrupt the body: fail the call, stop the edge's stream.
				this.write({ t: "req-cancel", id: frame.id });
				this.finish(
					frame.id,
					new Error("network connection lost (a chunk was missing)"),
				);
				return true;
			}
			call.received = frame.n;
			call.queue.push(base64ToBytes(frame.data));
			call.wake?.();
		} else if (frame.t === "res-end") {
			call.ended = true;
			call.wake?.();
		} else {
			this.finish(
				frame.id,
				new Error(`network connection lost (${frame.message})`),
			);
		}
		return true;
	}

	private response(
		id: string,
		call: Call,
		head: Extract<TunnelEdgeFrame, { t: "res-head" }>,
	) {
		const headers = new Headers();
		for (const [name, value] of head.headers) headers.append(name, value);
		if (NO_BODY.has(head.status))
			return new Response(null, { status: head.status, headers });
		const ack = () => {
			if (call.consumed > call.acked) {
				call.acked = call.consumed;
				this.write({ t: "res-ack", id, upto: call.consumed });
			}
		};
		let body: ReadableStream<Uint8Array> = new ReadableStream<Uint8Array>(
			{
				pull: async (controller) => {
					for (;;) {
						const next = call.queue.shift();
						if (next) {
							call.consumed++;
							// Credit goes back when half the window is consumed, or at once when the reader caught up.
							if (
								!call.queue.length ||
								call.consumed - call.acked >= TURN_BOX_TUNNEL_WINDOW / 2
							)
								ack();
							controller.enqueue(next);
							return;
						}
						if (call.error) {
							this.calls.delete(id);
							controller.error(call.error);
							return;
						}
						if (call.ended) {
							this.calls.delete(id);
							call.signal?.removeEventListener("abort", call.onAbort);
							controller.close();
							return;
						}
						await new Promise<void>((resolve) => {
							call.wake = resolve;
						});
					}
				},
				cancel: () => {
					if (this.calls.delete(id)) this.write({ t: "req-cancel", id });
					call.signal?.removeEventListener("abort", call.onAbort);
				},
			},
			{ highWaterMark: 0 },
		);
		// The edge's own gzip (the history answer) is inflated here, as a real fetch does.
		if (headers.get("content-encoding") === "gzip") {
			headers.delete("content-encoding");
			headers.delete("content-length");
			body = body.pipeThrough(
				new DecompressionStream("gzip") as unknown as ReadableWritablePair<
					Uint8Array,
					Uint8Array
				>,
			);
		}
		return new Response(body, { status: head.status, headers });
	}

	/** The socket closed: calls before their head fail, streams in progress error. */
	closed() {
		if (this.down) return;
		this.down = true;
		for (const id of [...this.calls.keys()])
			this.finish(id, new TunnelClosed());
	}
}

function abortError(signal: AbortSignal | null | undefined) {
	return signal?.reason instanceof Error
		? signal.reason
		: new DOMException("The operation was aborted.", "AbortError");
}
