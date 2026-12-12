import {
	createServerTiming,
	type ServerTiming,
	withServerTiming,
} from "#/domain/server-timing";
import { viewerLabel } from "#/domain/viewer-label";
import { readSession } from "../auth/auth";
import { channelCall } from "../services/local-live-channel";
import { computerDefaults, computerOp } from "../services/local-live-computer";
import { liveRead, sendToLocalChat } from "../services/local-live-read";
import { socketOriginAllowed, trustedSocketOrigins } from "./socket-origin";

/**
 * The web and phone's live-fetch endpoints (docs/design/local-first-chats.md
 * 3.5, 3.6 and docs/design/local-only-chats.md 4.3), served before the app
 * router so nothing here enters the client bundle. All are POST with the
 * session cookie and a same-origin check:
 *
 * - `/api/local-live/read`  {sessionId, deviceId?, op, args}: a chat's content
 *   read live from its computer; the answer is a newline-delimited JSON stream
 *   that always ends with an `end` or `error` line. `deviceId` names the
 *   computer for a local-only user's chat (the database has no record of it);
 * - `/api/local-live/send`  {sessionId, messageId, payload}: a message sealed
 *   to the computer's key and queued for it (minutes), for a chat the database
 *   knows. A local-only user's sends take the computer door instead;
 * - `/api/local-live/computer`  {deviceId, op, chatId?, args?, messageId?,
 *   payload?}: for a user on the local-only rollout, the computer as a whole:
 *   `list` its chats and project groups, `send` a message (live, nothing
 *   queued), `stop` a turn, `place` a new chat. Nothing is kept here.
 * - `/api/local-live/channel`  {chatId, deviceId?, request}: one call of the
 *   web's channel to the app for a chat on a computer (Files, Diff, ...:
 *   src/domain/remote-channel.ts), sealed here to the computer's key; the
 *   answer is the relayed stream, with Server-Timing.
 *
 * There is no web UI here: a client calls these when it needs them (lazily).
 */
export const LIVE_READ_PATH = "/api/local-live/read";
export const LIVE_SEND_PATH = "/api/local-live/send";
export const LIVE_COMPUTER_PATH = "/api/local-live/computer";
export const LIVE_CHANNEL_PATH = "/api/local-live/channel";

export type LocalLiveHandlerDeps = {
	trustedOrigins(): readonly string[];
	session(
		headers: Headers,
	): Promise<{ userId: string; sessionId: string } | null>;
	read: typeof liveRead;
	send: typeof sendToLocalChat;
	computer: typeof computerOp;
	channel: typeof channelCall;
};

export const localLiveDefaults: LocalLiveHandlerDeps = {
	trustedOrigins: trustedSocketOrigins,
	session: async (headers) => {
		const found = await readSession(headers);
		return found
			? { userId: found.user.id, sessionId: found.session.id }
			: null;
	},
	read: (input) => liveRead(input, computerDefaults),
	send: sendToLocalChat,
	computer: computerOp,
	channel: (input) => channelCall(input),
};

const UUID = /^[0-9a-f-]{36}$/i;

const refuse = (status: number, error: string) =>
	Response.json(
		{ error },
		{ status, headers: { "cache-control": "no-store" } },
	);

/** The viewing session's opaque id: a hash, so the computer's approval list never holds a session token. */
async function viewerId(sessionId: string) {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(`ytimesy-viewer|${sessionId}`),
	);
	return Array.from(new Uint8Array(digest).slice(0, 16), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
}

export async function handleLocalLiveRead(
	request: Request,
	deps: LocalLiveHandlerDeps = localLiveDefaults,
): Promise<Response | null> {
	const path = new URL(request.url).pathname;
	if (
		path !== LIVE_READ_PATH &&
		path !== LIVE_SEND_PATH &&
		path !== LIVE_COMPUTER_PATH &&
		path !== LIVE_CHANNEL_PATH
	)
		return null;
	if (request.method !== "POST") return new Response(null, { status: 405 });
	if (
		!socketOriginAllowed(request.headers.get("origin"), deps.trustedOrigins())
	)
		return refuse(403, "origin");
	const timing = createServerTiming();
	const session = await timing.time("auth", () =>
		deps.session(request.headers),
	);
	if (!session) return refuse(401, "sign-in");
	const answer = await serve(request, deps, path, session, timing);
	// Where the time went, for the browser's network panel: this server's hops,
	// then the edge's own (its Server-Timing, renamed). Durations only.
	return withServerTiming(answer, timing, {
		upstream: answer.headers.get("server-timing"),
		prefix: "edge-",
	});
}

async function serve(
	request: Request,
	deps: LocalLiveHandlerDeps,
	path: string,
	session: { userId: string; sessionId: string },
	timing: ServerTiming,
): Promise<Response> {
	let body: Record<string, unknown>;
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return refuse(400, "bad-request");
	}
	const viewer = {
		id: await viewerId(session.sessionId),
		label: viewerLabel(request.headers.get("user-agent")),
	};
	const deviceId = typeof body.deviceId === "string" ? body.deviceId : null;
	if (deviceId !== null && !UUID.test(deviceId))
		return refuse(400, "bad-request");
	if (path === LIVE_CHANNEL_PATH) {
		const chatId = typeof body.chatId === "string" ? body.chatId : "";
		if (!UUID.test(chatId)) return refuse(400, "bad-request");
		return deps.channel({
			userId: session.userId,
			chatId,
			...(deviceId ? { deviceId } : {}),
			request: body.request ?? null,
			viewer,
			timing,
		});
	}
	if (path === LIVE_COMPUTER_PATH) {
		if (deviceId === null) return refuse(400, "bad-request");
		const chatId = typeof body.chatId === "string" ? body.chatId : null;
		if (chatId !== null && !UUID.test(chatId))
			return refuse(400, "bad-request");
		return deps.computer({
			userId: session.userId,
			deviceId,
			op: typeof body.op === "string" ? body.op : "",
			...(chatId ? { chatId } : {}),
			args: body.args ?? {},
			...(body.payload !== undefined ? { payload: body.payload } : {}),
			...(typeof body.messageId === "string"
				? { messageId: body.messageId }
				: {}),
			viewer,
			timing,
		});
	}
	const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
	if (!UUID.test(sessionId)) return refuse(400, "bad-request");
	if (path === LIVE_SEND_PATH) {
		return deps.send({
			userId: session.userId,
			sessionId,
			messageId: typeof body.messageId === "string" ? body.messageId : "",
			payload: body.payload ?? null,
		});
	}
	return deps.read({
		userId: session.userId,
		sessionId,
		...(deviceId ? { deviceId } : {}),
		op: typeof body.op === "string" ? body.op : "",
		args: body.args ?? {},
		viewer,
		timing,
	});
}
