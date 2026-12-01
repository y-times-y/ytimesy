import {
	bytesToBase64,
	TURN_BOX_TUNNEL_CHUNK_BYTES,
	TURN_BOX_TUNNEL_COALESCE_MS,
	TURN_BOX_TUNNEL_MAX_IN_FLIGHT,
	TURN_BOX_TUNNEL_WINDOW,
	type TunnelEdgeFrame,
	type TunnelRequestFrame,
	tunnelBoxFrame,
} from "../../domain/turn-box-tunnel";

/**
 * The edge end of a box socket's tunnel (domain/turn-box-tunnel.ts): a `req`
 * frame becomes a Request that `handle` answers with the very route an HTTP
 * call would reach, and the Response travels back as numbered, credit-paced
 * chunks. Calls run concurrently (a model stream lasts minutes; a renewal or
 * Stop must not wait behind it); the socket's other messages are not affected.
 */
export type TunnelServerOptions = {
	/** Whether the socket tunnels this path (pathname only). */
	readonly allowed: (pathname: string) => boolean;
	/** Whether the frame's credentials belong to THIS socket's turn or box (checked on every frame). */
	readonly authorize: (headers: Headers) => Promise<boolean>;
	/** The route: in the Worker, the same entry an HTTP request reaches. */
	readonly handle: (request: Request) => Promise<Response>;
	readonly log?: (message: string, detail: Record<string, unknown>) => void;
	readonly coalesceMs?: number;
};

type Call = {
	readonly controller: AbortController;
	acked: number;
	sent: number;
	wake: (() => void) | null;
};

export function createTunnelServer(
	send: (text: string) => void,
	options: TunnelServerOptions,
) {
	const calls = new Map<string, Call>();
	const coalesceMs = options.coalesceMs ?? TURN_BOX_TUNNEL_COALESCE_MS;
	const emit = (frame: TunnelEdgeFrame) => {
		try {
			send(JSON.stringify(frame));
		} catch {
			// A socket that closed: the box's reconnect decides.
		}
	};
	const waitForCredit = async (call: Call) => {
		while (
			call.sent - call.acked >= TURN_BOX_TUNNEL_WINDOW &&
			!call.controller.signal.aborted
		)
			await new Promise<void>((resolve) => {
				call.wake = resolve;
			});
		if (call.controller.signal.aborted)
			throw new DOMException("", "AbortError");
	};

	const run = async (frame: TunnelRequestFrame) => {
		const { id } = frame;
		const call: Call = {
			controller: new AbortController(),
			acked: 0,
			sent: 0,
			wake: null,
		};
		calls.set(id, call);
		const refuse = (status: number) => {
			emit({ t: "res-head", id, status, headers: [] });
			emit({ t: "res-end", id });
		};
		try {
			const url = new URL(frame.path, "https://box.invalid");
			if (!options.allowed(url.pathname)) return refuse(404);
			const headers = new Headers(frame.headers);
			headers.delete("content-length");
			headers.delete("content-encoding");
			if (!(await options.authorize(headers))) return refuse(401);
			if (frame.body !== undefined)
				headers.set(
					"content-length",
					String(new TextEncoder().encode(frame.body).length),
				);
			const response = await options.handle(
				new Request(`https://box.invalid${frame.path}`, {
					method: "POST",
					headers,
					...(frame.body !== undefined ? { body: frame.body } : {}),
					signal: call.controller.signal,
				}),
			);
			if (call.controller.signal.aborted) {
				await response.body?.cancel().catch(() => undefined);
				return;
			}
			emit({
				t: "res-head",
				id,
				status: response.status,
				headers: [...response.headers],
			});
			const reader = response.body?.getReader();
			// Stop or a closed socket: the upstream body is released at once, not at its next chunk.
			call.controller.signal.addEventListener(
				"abort",
				() => void reader?.cancel().catch(() => undefined),
				{ once: true },
			);
			let pending: Uint8Array[] = [];
			let pendingBytes = 0;
			let timer: ReturnType<typeof setTimeout> | undefined;
			let chunkNumber = 0;
			let sending: Promise<void> = Promise.resolve();
			const flush = () => {
				sending = sending.then(async () => {
					if (!pendingBytes) return;
					const joined = new Uint8Array(pendingBytes);
					let offset = 0;
					for (const part of pending) {
						joined.set(part, offset);
						offset += part.length;
					}
					pending = [];
					pendingBytes = 0;
					for (
						let start = 0;
						start < joined.length;
						start += TURN_BOX_TUNNEL_CHUNK_BYTES
					) {
						await waitForCredit(call);
						call.sent++;
						emit({
							t: "res-chunk",
							id,
							n: ++chunkNumber,
							data: bytesToBase64(
								joined.subarray(start, start + TURN_BOX_TUNNEL_CHUNK_BYTES),
							),
						});
					}
				});
				return sending;
			};
			try {
				while (reader) {
					const next = await reader.read();
					if (next.done) break;
					pending.push(next.value);
					pendingBytes += next.value.length;
					if (pendingBytes >= TURN_BOX_TUNNEL_CHUNK_BYTES) {
						if (timer) clearTimeout(timer);
						timer = undefined;
						// Reading stops here while the box is behind (backpressure).
						await flush();
					} else if (!timer) {
						timer = setTimeout(() => {
							timer = undefined;
							void flush().catch(() => undefined);
						}, coalesceMs);
					}
				}
				if (timer) clearTimeout(timer);
				await flush();
				emit({ t: "res-end", id });
			} catch (error) {
				if (timer) clearTimeout(timer);
				await reader?.cancel().catch(() => undefined);
				if (!call.controller.signal.aborted)
					emit({
						t: "res-error",
						id,
						message: error instanceof Error ? error.message.slice(0, 200) : "",
					});
			}
		} catch (error) {
			if (!call.controller.signal.aborted) {
				options.log?.("A box tunnel call failed.", {
					name: error instanceof Error ? error.name : typeof error,
				});
				emit({ t: "res-error", id, message: "The edge could not answer." });
			}
		} finally {
			calls.delete(id);
		}
	};

	return {
		/** One socket message from the box; resolves when a `req` has been fully answered. */
		async frame(text: string): Promise<void> {
			let parsed: ReturnType<typeof tunnelBoxFrame.safeParse>;
			try {
				parsed = tunnelBoxFrame.safeParse(JSON.parse(text));
			} catch {
				return;
			}
			if (!parsed.success) return;
			const frame = parsed.data;
			if (frame.t === "req") {
				if (calls.has(frame.id)) return;
				if (calls.size >= TURN_BOX_TUNNEL_MAX_IN_FLIGHT) {
					emit({ t: "res-head", id: frame.id, status: 429, headers: [] });
					emit({ t: "res-end", id: frame.id });
					return;
				}
				await run(frame);
				return;
			}
			const call = calls.get(frame.id);
			if (!call) return;
			if (frame.t === "req-cancel") call.controller.abort();
			else call.acked = Math.max(call.acked, frame.upto);
			call.wake?.();
		},
		/** The socket closed: every call in flight is aborted (its upstream request too). */
		close() {
			for (const call of calls.values()) {
				call.controller.abort();
				call.wake?.();
			}
		},
		get inFlight() {
			return calls.size;
		},
	};
}
