import { trackInvocationTask } from "../adapters/invocation-tasks";
import {
	DESKTOP_PATH,
	type OpenDesktopRemote,
	runDesktopSession,
} from "./desktop-session";
import { logRelay } from "./relay-log";
import {
	SOCKET_ORIGIN_REFUSED,
	socketOriginAllowed,
	trustedSocketOrigins,
} from "./socket-origin";
import { runTerminalSession, TERMINAL_PATH } from "./terminal-session";
import { standardClientSocket } from "./web-socket";

/** How long the VM's viewer may take to answer the upgrade. */
const REMOTE_HANDSHAKE_MS = 8_000;

const openWorkerRemoteSocket: OpenDesktopRemote = async (url, auth) => {
	// Times the handshake only: a fetch signal stays bound to the upgraded
	// socket, so AbortSignal.timeout here cut every desktop off after 8s.
	const handshake = new AbortController();
	const timer = setTimeout(() => handshake.abort(), REMOTE_HANDSHAKE_MS);
	try {
		const response = await fetch(url.replace(/^ws/i, "http"), {
			headers: {
				Upgrade: "websocket",
				"Sec-WebSocket-Protocol": "binary",
				Authorization: auth.authorization,
			},
			signal: handshake.signal,
		});
		if (!response.webSocket) {
			logRelay("desktop", "upstream-status", { status: response.status });
			await response.body?.cancel();
			throw new Error("Desktop is not ready.");
		}
		response.webSocket.accept();
		return standardClientSocket(response.webSocket);
	} finally {
		clearTimeout(timer);
	}
};

/**
 * Terminal and desktop sockets on Workers. Session setup (auth, database, VM)
 * is tracked so the request's database scope stays open until it is done;
 * the established relay needs no database.
 */
export function handleWorkerSocket(request: Request): Response | null {
	const url = new URL(request.url);
	if (
		request.headers.get("upgrade")?.toLowerCase() !== "websocket" ||
		(url.pathname !== TERMINAL_PATH && url.pathname !== DESKTOP_PATH)
	)
		return null;
	if (
		!socketOriginAllowed(request.headers.get("origin"), trustedSocketOrigins())
	)
		return new Response(SOCKET_ORIGIN_REFUSED, { status: 403 });
	const pair = new WebSocketPair();
	const [client, server] = Object.values(pair);
	server.accept();
	const socket = standardClientSocket(server);
	trackInvocationTask(
		url.pathname === TERMINAL_PATH
			? runTerminalSession(socket, request.headers, url)
			: runDesktopSession(socket, request.headers, url, openWorkerRemoteSocket),
	);
	const protocols = request.headers.get("sec-websocket-protocol") ?? "";
	return new Response(null, {
		status: 101,
		webSocket: client,
		headers: protocols.split(",").some((value) => value.trim() === "binary")
			? { "Sec-WebSocket-Protocol": "binary" }
			: {},
	});
}
