import { LIVE_PROGRESS_PATH } from "#/domain/live-progress-socket";
import { USER_HUB_PATH } from "#/domain/user-hub";
import type { ClientSocket, SocketClose } from "../sockets/client-socket";
import { DESKTOP_PATH, runDesktopSession } from "../sockets/desktop-session";
import {
	handleLiveProgressSocket,
	liveSocketDefaults,
} from "../sockets/live-progress-socket";
import { openNodeRemoteSocket } from "../sockets/node-sockets";
import {
	SOCKET_ORIGIN_REFUSED,
	socketOriginAllowed,
	trustedSocketOrigins,
} from "../sockets/socket-origin";
import { runTerminalSession, TERMINAL_PATH } from "../sockets/terminal-session";
import {
	handleUserHubSocket,
	userHubSocketDefaults,
} from "../sockets/user-hub-socket";
import type { TaskRunner } from "./tasks";

/**
 * What the origin does with a WebSocket upgrade request: answer it with an
 * HTTP response (a refusal), or accept it and, once the HTTP server completed
 * the handshake, hand over the real socket (`bind`).
 */
export type UpgradeOutcome =
	| { kind: "reject"; response: Response }
	| {
			kind: "accept";
			/** Sec-WebSocket-Protocol to select, when the client offered it. */
			protocol?: string;
			bind(socket: ClientSocket): void;
	  };

/**
 * A browser socket the session code can use before the HTTP server finished
 * the handshake: sends are held, listeners are kept, and `attach` connects
 * them to the real socket (`ws` completes the upgrade after the handlers ran).
 */
export function deferredClientSocket() {
	let real: ClientSocket | null = null;
	let closed = false;
	let closeRequest: [number | undefined, string | undefined] | null = null;
	const held: Array<string | Uint8Array> = [];
	const messageListeners: Array<
		(data: string | Uint8Array, binary: boolean) => void
	> = [];
	const closeListeners: Array<(close?: SocketClose) => void> = [];
	const socket: ClientSocket = {
		get open() {
			return !closed && (real ? real.open : true);
		},
		send(data) {
			if (real) real.send(data);
			else if (!closed) held.push(data);
		},
		close(code, reason) {
			if (real) real.close(code, reason);
			else {
				closed = true;
				closeRequest = [code, reason];
			}
		},
		onMessage(listener) {
			messageListeners.push(listener);
			real?.onMessage(listener);
		},
		onClose(listener) {
			closeListeners.push(listener);
			real?.onClose(listener);
		},
	};
	return {
		socket,
		attach(target: ClientSocket) {
			real = target;
			for (const listener of messageListeners) target.onMessage(listener);
			for (const listener of closeListeners) target.onClose(listener);
			if (closeRequest) {
				target.close(...closeRequest);
				return;
			}
			for (const data of held.splice(0)) target.send(data);
		},
	};
}

/** Marks the responses the socket handlers return for "accepted". */
const accepted = new WeakMap<
	Response,
	ReturnType<typeof deferredClientSocket>
>();

/**
 * The Node counterpart of the Worker's socket handlers: the hub and live
 * progress sockets run the same handler code as on Workers (origin check,
 * session, caps) with a deferred socket in place of WebSocketPair; terminal
 * and desktop run their sessions straight on the `ws` socket.
 */
export function createUpgradeRouter(runner: TaskRunner) {
	const hold = (work: Promise<unknown>) => runner.track(work);
	const deferred = () => {
		const pair = deferredClientSocket();
		return { client: pair, server: pair.socket };
	};
	const upgrade = (client: unknown) => {
		const response = new Response(null, { status: 204 });
		accepted.set(response, client as ReturnType<typeof deferredClientSocket>);
		return response;
	};
	const viaHandler = async (
		answer: Response | null,
	): Promise<UpgradeOutcome | null> => {
		if (!answer) return null;
		const pair = accepted.get(answer);
		if (!pair) return { kind: "reject", response: answer };
		return { kind: "accept", bind: (socket) => pair.attach(socket) };
	};
	return async function route(request: Request): Promise<UpgradeOutcome> {
		const url = new URL(request.url);
		if (url.pathname === USER_HUB_PATH)
			return (
				(await viaHandler(
					await handleUserHubSocket(request, {
						...userHubSocketDefaults,
						accept: deferred,
						upgrade,
						hold,
					}),
				)) ?? notFound()
			);
		if (url.pathname === LIVE_PROGRESS_PATH)
			return (
				(await viaHandler(
					await handleLiveProgressSocket(request, {
						...liveSocketDefaults,
						accept: deferred,
						upgrade,
						hold,
					}),
				)) ?? notFound()
			);
		if (url.pathname === TERMINAL_PATH || url.pathname === DESKTOP_PATH) {
			if (
				!socketOriginAllowed(
					request.headers.get("origin"),
					trustedSocketOrigins(),
				)
			)
				return {
					kind: "reject",
					response: new Response(SOCKET_ORIGIN_REFUSED, { status: 403 }),
				};
			const offered = request.headers.get("sec-websocket-protocol") ?? "";
			return {
				kind: "accept",
				...(offered.split(",").some((value) => value.trim() === "binary")
					? { protocol: "binary" }
					: {}),
				bind(socket) {
					hold(
						url.pathname === TERMINAL_PATH
							? runTerminalSession(socket, request.headers, url)
							: runDesktopSession(
									socket,
									request.headers,
									url,
									openNodeRemoteSocket,
								),
					);
				},
			};
		}
		return notFound();
	};
}

function notFound(): UpgradeOutcome {
	return { kind: "reject", response: new Response(null, { status: 404 }) };
}
