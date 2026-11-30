import { STATUS_CODES } from "node:http";
import { WebSocket, WebSocketServer } from "ws";

export const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
const CLOSE_GRACE_MS = 2_000;

const ptySockets = new WebSocketServer({
	noServer: true,
	clientTracking: false,
	perMessageDeflate: false,
	maxPayload: MAX_MESSAGE_BYTES,
	closeTimeout: CLOSE_GRACE_MS,
	handleProtocols: (offered) => offered.has("binary") ? "binary" : false,
});

/** Answers an upgrade with a plain HTTP error and drops the socket. */
export function rejectUpgrade(socket, status, error) {
	const body = JSON.stringify({ error });
	socket.end(
		`HTTP/1.1 ${status} ${STATUS_CODES[status] ?? "Error"}\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`,
	);
}

/** Returns an accepted PTY socket, or null when the handshake fails. */
export function acceptWebSocket(request, socket, head) {
	// ws also accepts RFC 6455 draft version 8; this endpoint only serves v13.
	if (request.headers["sec-websocket-version"] !== "13") {
		rejectUpgrade(socket, 400, "websocket version must be 13");
		return null;
	}
	let connection = null;
	ptySockets.handleUpgrade(request, socket, head, (accepted) => {
		connection = accepted;
	});
	return connection;
}

/** Test compatibility for the interactive integration client's completed HTTP upgrade. */
export function webSocketConnection(socket, { role, head = Buffer.alloc(0), maxMessage = MAX_MESSAGE_BYTES }) {
	// ws has no public API for adopting an already-upgraded client socket. This
	// pinned-ws shim is only for the unchanged integration test's raw HTTP helper.
	if (role !== "client") throw new Error("Use acceptWebSocket for server upgrades");
	const client = new WebSocket(null, undefined, { autoPong: true, closeTimeout: CLOSE_GRACE_MS });
	client._isServer = false;
	client._bufferedAmount = 0;
	client.on("error", () => {});
	client.setSocket(socket, head, { maxPayload: maxMessage, allowSynchronousEvents: true });
	return {
		socket,
		get open() { return client.readyState === WebSocket.OPEN; },
		on(event, listener) { client.on(event, adaptListener(event, listener)); },
		once(event, listener) { client.once(event, adaptListener(event, listener)); },
		send(data, binary = typeof data !== "string") {
			if (this.open) client.send(data, { binary });
		},
		ping(data = "") { if (this.open) client.ping(data); },
		close(code = 1000, reason = "") { client.close(code, reason); },
	};
}

function adaptListener(event, listener) {
	return event === "close" ? (code, reason) => listener(code, reason.toString()) : listener;
}
