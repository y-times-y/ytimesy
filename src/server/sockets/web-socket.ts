import type { ClientSocket } from "./client-socket";
import { webSocketCloseReason } from "./close-reason";

/**
 * Adapts a standard WebSocket (a Workers one already accepted, or Node's
 * built-in client once open) to the shared session code.
 */
export function standardClientSocket(socket: WebSocket): ClientSocket {
	// From compatibility date 2026-10-08 a Workers WebSocket hands binary
	// frames over as Blob, which `new Uint8Array(...)` turns into zero bytes:
	// every VNC frame and keystroke arrived empty and both panels sat blank.
	socket.binaryType = "arraybuffer";
	return {
		get open() {
			return socket.readyState === WebSocket.OPEN;
		},
		send: (data) => socket.send(data),
		close: (code, reason) => {
			try {
				socket.close(code, webSocketCloseReason(reason));
			} catch {
				// Already closed, or the runtime rejected the frame: still close it.
				try {
					socket.close(code);
				} catch {}
			}
		},
		onMessage: (listener) =>
			socket.addEventListener("message", (event) =>
				typeof event.data === "string"
					? listener(event.data, false)
					: listener(new Uint8Array(event.data as ArrayBuffer), true),
			),
		onClose: (listener) => {
			socket.addEventListener("close", (event) =>
				listener({ code: event.code, reason: event.reason }),
			);
			socket.addEventListener("error", () => listener({ reason: "error" }));
		},
	};
}
