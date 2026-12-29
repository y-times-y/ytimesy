import {
	type LivePreviewMessage,
	parseLivePreview,
} from "#/domain/claude-feed-preview";
import { createLiveProgressCopy } from "#/domain/live-progress";
import {
	LIVE_PROGRESS_PATH,
	LIVE_SOCKET_CLOSE,
	LIVE_SOCKET_PING,
	LIVE_SOCKET_PONG,
	type LiveProgressMessage,
} from "#/domain/live-progress-socket";
import { progressReopenDelayMs } from "#/domain/session-progress";
import { browserReturns } from "../app/browser-returns";

/** How often the browser pings; the chat's object answers without waking. */
export const LIVE_SOCKET_PING_MS = 10_000;
/** A ping with nothing heard this long after it: the socket is dead. */
export const LIVE_SOCKET_REPLY_MS = 10_000;
/** The same once the person is back or the network changed: they are looking. */
export const LIVE_SOCKET_RETURN_REPLY_MS = 5_000;
/** Until its first copy arrived (a long chat on a slow line) a socket may be silent this long. */
export const LIVE_SOCKET_FIRST_COPY_MS = 75_000;
/** A page hidden for less than this slept through nothing worth asking about. */
export const LIVE_PROBE_AFTER_AWAY_MS = 5_000;
/** A connection started this recently is already the new one. */
const JUST_STARTED_MS = 2_000;
/**
 * Sockets in a row that never delivered a snapshot before this connection
 * switches to the event stream (a proxy that blocks WebSockets, a server
 * without the route).
 */
export const SOCKET_FAILURES_BEFORE_STREAM = 2;

type SocketLike = {
	send(data: string): void;
	close(code?: number, reason?: string): void;
	onopen: (() => void) | null;
	onmessage: ((event: { data: unknown }) => void) | null;
	onclose: ((event: { code: number }) => void) | null;
	onerror: (() => void) | null;
};
type EventSourceLike = {
	readonly readyState: number;
	close(): void;
	onopen: (() => void) | null;
	onerror: (() => void) | null;
	addEventListener(
		type: "progress" | "delta",
		listener: (event: { data: string; lastEventId: string }) => void,
	): void;
};
const EVENT_SOURCE_CLOSED = 2;

export type LiveProgressOptions = {
	projectId: string;
	sessionId: string;
	/** A whole snapshot of the chat, newest last; revisions only grow. */
	onProgress(revision: string, progress: unknown): void;
	/**
	 * Text a running Claude Code turn wrote that its step has not published
	 * yet (claude-feed-preview.ts): shown until a snapshot carries it. Only
	 * the socket carries previews.
	 */
	onPreview?(preview: LivePreviewMessage): void;
	/** The connection delivers (its first snapshot arrived, or the stream opened). */
	onOpen(): void;
	/** It stopped delivering; it reconnects by itself. */
	onDrop(): void;
	location?: { protocol: string; host: string };
	createSocket?: (url: string) => SocketLike;
	createEventSource?: (url: string) => EventSourceLike;
	/** Tells when the person is back after `awayMs` (the browser's events by default). */
	watchReturn?: (wake: (awayMs: number) => void) => () => void;
};

/**
 * Set for the rest of the page once the server said it does not offer the
 * socket: later chats open the stream directly.
 */
let socketNotOffered = false;
export function resetLiveProgressSocketOffer() {
	socketNotOffered = false;
}

export function liveProgressUrls(
	location: { protocol: string; host: string },
	projectId: string,
	sessionId: string,
) {
	const query = new URLSearchParams({ projectId, sessionId });
	const scheme = location.protocol === "https:" ? "wss:" : "ws:";
	return {
		socket: `${scheme}//${location.host}${LIVE_PROGRESS_PATH}?${query}`,
		stream: `/api/agent/progress?${query}&deltas=1`,
	};
}

/**
 * The open chat's live progress: a WebSocket when the server offers one, else
 * the older event stream. Either reconnects with backoff, and every
 * (re)connect starts with a whole snapshot, so a missed push is never lost.
 * Returns the function that closes it for good.
 */
export function openLiveProgress(options: LiveProgressOptions): () => void {
	const urls = liveProgressUrls(
		options.location ?? window.location,
		options.projectId,
		options.sessionId,
	);
	const createSocket =
		options.createSocket ??
		((url: string) => new WebSocket(url) as unknown as SocketLike);
	const createEventSource =
		options.createEventSource ??
		((url: string) => new EventSource(url) as unknown as EventSourceLike);
	let closed = false;
	let attempt = 0;
	let failedSockets = 0;
	let retry: ReturnType<typeof setTimeout> | undefined;
	let stopCurrent = () => {};
	let startedAt = 0;
	/** The current connection, asked whether it still lives (the person is back). */
	let checkCurrent = () => {};

	const reconnect = (delayMs: number) => {
		if (closed) return;
		clearTimeout(retry);
		retry = setTimeout(() => {
			retry = undefined;
			connect();
		}, delayMs);
	};
	const connect = () => {
		if (closed) return;
		startedAt = Date.now();
		if (socketNotOffered || failedSockets >= SOCKET_FAILURES_BEFORE_STREAM)
			openStream();
		else openSocket();
	};

	const openSocket = () => {
		const socket = createSocket(urls.socket);
		const copy = createLiveProgressCopy(options.sessionId);
		let delivering = false;
		let ping: ReturnType<typeof setInterval> | undefined;
		let reply: ReturnType<typeof setTimeout> | undefined;
		let replyBy = Number.POSITIVE_INFINITY;
		const heard = () => {
			clearTimeout(reply);
			replyBy = Number.POSITIVE_INFINITY;
		};
		// Anything heard answers it: a pong, or an update already on its way.
		const ask = (withinMs: number, dead: () => void) => {
			try {
				socket.send(LIVE_SOCKET_PING);
			} catch {}
			const by = Date.now() + withinMs;
			if (by >= replyBy) return;
			clearTimeout(reply);
			replyBy = by;
			reply = setTimeout(dead, withinMs);
		};
		const firstCopy = setTimeout(() => end(null), LIVE_SOCKET_FIRST_COPY_MS);
		const detach = () => {
			clearInterval(ping);
			clearTimeout(firstCopy);
			heard();
			socket.onopen = null;
			socket.onmessage = null;
			socket.onclose = null;
			socket.onerror = null;
		};
		const end = (code: number | null) => {
			detach();
			try {
				socket.close();
			} catch {}
			checkCurrent = () => {};
			if (closed) return;
			if (delivering) options.onDrop();
			if (code === LIVE_SOCKET_CLOSE.notOffered) {
				socketNotOffered = true;
				connect();
				return;
			}
			if (!delivering && ++failedSockets >= SOCKET_FAILURES_BEFORE_STREAM) {
				connect();
				return;
			}
			reconnect(
				code === LIVE_SOCKET_CLOSE.reauthorize
					? 0
					: progressReopenDelayMs(attempt++),
			);
		};
		stopCurrent = () => {
			detach();
			try {
				socket.close(1000);
			} catch {}
		};
		checkCurrent = () => {
			if (delivering)
				// The person is looking: the new one does not wait out a delay.
				ask(LIVE_SOCKET_RETURN_REPLY_MS, () => {
					options.onDrop();
					restart();
				});
			else if (Date.now() - startedAt >= JUST_STARTED_MS) restart();
		};
		socket.onopen = () => {
			ping = setInterval(() => {
				if (delivering) ask(LIVE_SOCKET_REPLY_MS, () => end(null));
			}, LIVE_SOCKET_PING_MS);
		};
		socket.onmessage = (event) => {
			heard();
			if (typeof event.data !== "string" || event.data === LIVE_SOCKET_PONG)
				return;
			let message: LiveProgressMessage;
			try {
				message = JSON.parse(event.data);
			} catch {
				return;
			}
			if (typeof message?.revision !== "string") {
				// Previews only over a copy this socket delivered.
				const preview = delivering ? parseLivePreview(message) : null;
				if (preview) options.onPreview?.(preview);
				return;
			}
			const progress = message.delta
				? copy.delta(message.delta)
				: copy.full(message.progress);
			if (progress === "resync") {
				end(null);
				return;
			}
			if (!progress) return;
			if (!delivering) {
				delivering = true;
				clearTimeout(firstCopy);
				attempt = 0;
				failedSockets = 0;
				options.onOpen();
			}
			options.onProgress(message.revision, progress);
		};
		socket.onclose = (event) => end(event.code);
	};

	const openStream = () => {
		const source = createEventSource(urls.stream);
		// A stream has no ping to ask with: it is opened again.
		checkCurrent = () => {
			if (Date.now() - startedAt < JUST_STARTED_MS) return;
			options.onDrop();
			restart();
		};
		const copy = createLiveProgressCopy(options.sessionId);
		source.addEventListener("delta", (event) => {
			let data: unknown;
			try {
				data = JSON.parse(event.data);
			} catch {
				data = null;
			}
			const progress = copy.delta(data);
			if (progress === "resync" || data === null) {
				source.close();
				options.onDrop();
				reconnect(0);
			} else if (progress) options.onProgress(event.lastEventId, progress);
		});
		source.addEventListener("progress", (event) => {
			let progress: unknown;
			try {
				progress = JSON.parse(event.data);
			} catch {
				return;
			}
			const next = copy.full(progress);
			if (next) options.onProgress(event.lastEventId, next);
		});
		source.onopen = () => {
			attempt = 0;
			options.onOpen();
		};
		source.onerror = () => {
			options.onDrop();
			// The browser retries by itself unless the reconnect was refused.
			if (source.readyState === EVENT_SOURCE_CLOSED && !retry) {
				source.close();
				reconnect(progressReopenDelayMs(attempt++));
			}
		};
		stopCurrent = () => source.close();
	};

	/** Now, on a new connection; failures of the old network say nothing about this one. */
	const restart = () => {
		clearTimeout(retry);
		retry = undefined;
		attempt = 0;
		failedSockets = 0;
		stopCurrent();
		connect();
	};

	connect();
	const stopWatching = (options.watchReturn ?? browserReturns)((awayMs) => {
		if (closed) return;
		// A reconnect waiting out its delay goes now.
		if (retry !== undefined) restart();
		else if (awayMs >= LIVE_PROBE_AFTER_AWAY_MS) checkCurrent();
	});
	return () => {
		closed = true;
		stopWatching();
		clearTimeout(retry);
		stopCurrent();
	};
}
