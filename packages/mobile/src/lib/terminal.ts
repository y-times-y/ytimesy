import { silentReconnectDelayMs } from "#/domain/silent-reconnect";
import {
	TERMINAL_SOCKET_OPEN_TIMEOUT_MS,
	terminalClosedMessage,
} from "#/domain/workspace-terminal";
import { requestHeaders } from "./api";
import { BASE_URL } from "./config";
import { SocketWithHeaders } from "./live";

const errorIn = (text: string): string | null => {
	try {
		const said = JSON.parse(text) as { type?: unknown; message?: unknown };
		return said.type === "error" ? String(said.message) : null;
	} catch {
		return null;
	}
};

export type TerminalSize = { readonly cols: number; readonly rows: number };

/**
 * The shell on a thread's machine. A live one that drops without a reason (a
 * deploy, a change of network) is attached again by itself: it kept running.
 */
export function openTerminal(
	chat: { readonly projectId: string; readonly sessionId: string },
	first: TerminalSize,
	on: {
		/** The shell answered; what was drawn before is from another connection. */
		readonly live: () => void;
		readonly output: (bytes: Uint8Array) => void;
		readonly closed: (message: string) => void;
	},
) {
	let size = first;
	let socket: WebSocket | null = null;
	let over = false;
	let attempt = 0;
	/** Typed before the shell answered, as while its machine starts. */
	let early = "";
	let answered = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const end = (message: string) => {
		if (over) return;
		over = true;
		clearTimeout(timer);
		socket?.close();
		on.closed(message);
	};
	const connect = () => {
		let live = false;
		const query = new URLSearchParams({
			...chat,
			cols: String(size.cols),
			rows: String(size.rows),
		});
		const current = new SocketWithHeaders(
			`${BASE_URL.replace(/^http/, "ws")}/api/terminal?${query}`,
			undefined,
			{ headers: requestHeaders() },
		);
		socket = current;
		current.binaryType = "arraybuffer";
		timer = setTimeout(
			() => end("The terminal did not answer."),
			TERMINAL_SOCKET_OPEN_TIMEOUT_MS,
		);
		current.onopen = () => {
			clearTimeout(timer);
			current.send(JSON.stringify({ type: "resize", ...size }));
		};
		current.onmessage = ({ data }: { data: unknown }) => {
			if (over) return;
			const error = typeof data === "string" ? errorIn(data) : null;
			if (error) return end(error);
			if (!live) {
				live = true;
				attempt = 0;
				answered = true;
				on.live();
				if (early) current.send(early);
				early = "";
			}
			on.output(
				typeof data === "string"
					? new TextEncoder().encode(data)
					: new Uint8Array(data as ArrayBuffer),
			);
		};
		current.onclose = ({ reason, code }) => {
			answered = false;
			if (over) return;
			clearTimeout(timer);
			const delay = silentReconnectDelayMs({
				wasConnected: live || attempt > 0,
				reason,
				attempt,
			});
			if (delay === null)
				return end(terminalClosedMessage({ reason, wasClean: code === 1000 }));
			attempt += 1;
			timer = setTimeout(connect, delay);
		};
	};
	connect();
	return {
		send(data: string) {
			if (!answered) early += data;
			else if (socket?.readyState === WebSocket.OPEN) socket.send(data);
		},
		resize(next: TerminalSize) {
			size = next;
			if (socket?.readyState === WebSocket.OPEN)
				socket.send(JSON.stringify({ type: "resize", ...next }));
		},
		close() {
			over = true;
			clearTimeout(timer);
			socket?.close();
		},
	};
}
