import type { RemoteSocket } from "#/server/sockets/client-socket";
import { standardClientSocket } from "#/server/sockets/web-socket";

/** Headers (the request signature among them) and subprotocols for one WebSocket to a workspace host. */
export type HostSocketRequest = {
	readonly headers: Readonly<Record<string, string>>;
	readonly protocols?: readonly string[];
};

/** Opens a WebSocket to `url` (ws: or wss:), resolving once it is open. */
export type OpenHostSocket = (
	url: string,
	request: HostSocketRequest,
) => Promise<RemoteSocket>;

/** How long a host may take to answer the upgrade. */
const HANDSHAKE_MS = 10_000;

/** On Workers a WebSocket client is a fetch with Upgrade; the answer carries the socket. */
async function openWorkersHostSocket(url: string, request: HostSocketRequest) {
	// Times the handshake only: a fetch signal stays bound to the upgraded socket.
	const handshake = new AbortController();
	const timer = setTimeout(() => handshake.abort(), HANDSHAKE_MS);
	try {
		const response = await fetch(url.replace(/^ws/i, "http"), {
			headers: {
				...request.headers,
				Upgrade: "websocket",
				...(request.protocols?.length
					? { "Sec-WebSocket-Protocol": request.protocols.join(", ") }
					: {}),
			},
			signal: handshake.signal,
		});
		if (!response.webSocket) {
			await response.body?.cancel();
			throw new Error(
				`The EC2 workspace host refused the connection (HTTP ${response.status}).`,
			);
		}
		response.webSocket.accept();
		return standardClientSocket(response.webSocket);
	} finally {
		clearTimeout(timer);
	}
}

/** Node's built-in WebSocket (undici) takes request headers as a non-standard option. */
function openNodeHostSocket(url: string, request: HostSocketRequest) {
	return new Promise<RemoteSocket>((resolve, reject) => {
		const NodeWebSocket = WebSocket as unknown as new (
			url: string,
			init: { headers: Record<string, string>; protocols: string[] },
		) => WebSocket;
		const socket = new NodeWebSocket(url, {
			headers: { ...request.headers },
			protocols: [...(request.protocols ?? [])],
		});
		socket.binaryType = "arraybuffer";
		const timer = setTimeout(() => {
			socket.close();
			reject(
				new Error(
					"The EC2 workspace host did not open the connection in time.",
				),
			);
		}, HANDSHAKE_MS);
		socket.addEventListener("open", () => {
			clearTimeout(timer);
			resolve(standardClientSocket(socket));
		});
		socket.addEventListener("error", () => {
			clearTimeout(timer);
			reject(new Error("The EC2 workspace host refused the connection."));
		});
	});
}

export const openHostSocket: OpenHostSocket = (url, request) =>
	"WebSocketPair" in globalThis
		? openWorkersHostSocket(url, request)
		: openNodeHostSocket(url, request);
