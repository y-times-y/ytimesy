import { applyConversationDelta } from "#/domain/conversation-delivery";
import {
	LIVE_PROGRESS_PATH,
	LIVE_SOCKET_CLOSE,
	LIVE_SOCKET_PING,
	LIVE_SOCKET_PONG,
} from "#/domain/live-progress-socket";
import type { SessionItem, SessionTurnStatus } from "#/domain/session-item";
import { requestHeaders } from "./api";
import { BASE_URL } from "./config";

/** A chat as the live socket last described it. */
export type LiveProgress = {
	readonly sessionId: string;
	readonly items: readonly SessionItem[];
	readonly hasOlderItems: boolean;
	readonly turnStatus: SessionTurnStatus;
	readonly phase?: "workspace";
	/** With `phase`: the thread's own machine is waking. */
	readonly waking?: boolean;
};

type Copy = Parameters<typeof applyConversationDelta>[0];
type Delta = Parameters<typeof applyConversationDelta>[1];
type Frame = {
	readonly revision?: string;
	readonly progress?: LiveProgress & { readonly window?: Copy["window"] };
	readonly delta?: Delta;
};

const PING_MS = 30_000;
const LONGEST_RETRY_MS = 8_000;

/** The copy after a frame; null when it needs a new full copy. */
export function copyAfter(copy: Copy | null, frame: Frame): Copy | null {
	if (frame.progress)
		return { progress: frame.progress, window: frame.progress.window };
	return copy && frame.delta ? applyConversationDelta(copy, frame.delta) : null;
}

export function retryDelay(failures: number) {
	return Math.min(LONGEST_RETRY_MS, 400 * 2 ** Math.min(failures, 5));
}

// React Native's socket takes headers; the web's type does not say so.
export const SocketWithHeaders = WebSocket as unknown as new (
	url: string,
	protocols: undefined,
	options: { headers: Record<string, string> },
) => WebSocket;

/**
 * Follows a chat over the server's live socket: a full copy, then deltas. A
 * delta the copy cannot take, a dropped socket and the server's regular
 * re-authorisation all end the same way: reconnect and take a full copy.
 * Returns the function that stops it.
 */
export function followChat(
	chat: { readonly projectId: string; readonly sessionId: string },
	on: {
		readonly progress: (progress: LiveProgress) => void;
		/** The server does not offer the socket here: the caller polls. */
		readonly notOffered: () => void;
		readonly gone: () => void;
		readonly connection?: (connected: boolean) => void;
	},
) {
	let socket: WebSocket | null = null;
	let stopped = false;
	let failures = 0;
	let retry: ReturnType<typeof setTimeout> | undefined;
	const url = `${BASE_URL.replace(/^http/, "ws")}${LIVE_PROGRESS_PATH}?${new URLSearchParams(chat)}`;

	const connect = () => {
		let copy: Copy | null = null;
		const current = new SocketWithHeaders(url, undefined, {
			headers: requestHeaders(),
		});
		socket = current;
		const ping = setInterval(() => {
			if (current.readyState === WebSocket.OPEN) current.send(LIVE_SOCKET_PING);
		}, PING_MS);
		current.onmessage = ({ data }) => {
			if (stopped || typeof data !== "string" || data === LIVE_SOCKET_PONG)
				return;
			let frame: Frame;
			try {
				frame = JSON.parse(data) as Frame;
			} catch {
				return;
			}
			// A frame without a revision is a preview, not the conversation.
			if (!frame.revision || (!frame.progress && !frame.delta)) return;
			copy = copyAfter(copy, frame);
			if (!copy) return current.close();
			if (failures > 0) on.connection?.(true);
			failures = 0;
			on.progress(copy.progress as LiveProgress);
		};
		current.onclose = ({ code }) => {
			clearInterval(ping);
			if (stopped) return;
			if (code === LIVE_SOCKET_CLOSE.notOffered) return on.notOffered();
			if (code === LIVE_SOCKET_CLOSE.gone) return on.gone();
			if (code === LIVE_SOCKET_CLOSE.reauthorize) return connect();
			failures += 1;
			// One quiet retry first: a network change is not news.
			if (failures === 2) on.connection?.(false);
			retry = setTimeout(connect, retryDelay(failures - 1));
		};
	};
	connect();
	return () => {
		stopped = true;
		clearTimeout(retry);
		socket?.close();
	};
}
