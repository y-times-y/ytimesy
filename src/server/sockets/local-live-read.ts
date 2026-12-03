import { viewerLabel } from "#/domain/viewer-label";
import { readSession } from "../auth/auth";
import { liveRead, sendToLocalChat } from "../services/local-live-read";
import { socketOriginAllowed, trustedSocketOrigins } from "./socket-origin";

/**
 * The web and phone's live-fetch endpoints (docs/design/local-first-chats.md
 * 3.5, 3.6), served before the app router so nothing here enters the client
 * bundle. Both are POST with the session cookie and a same-origin check:
 *
 * - `/api/local-live/read`  {sessionId, op, args}: a chat's content read live
 *   from its computer; the answer is a newline-delimited JSON stream that
 *   always ends with an `end` or `error` line;
 * - `/api/local-live/send`  {sessionId, messageId, payload}: a message sealed
 *   to the computer's key and queued for it (minutes).
 *
 * There is no web UI here: a client calls these when it needs them (lazily).
 */
export const LIVE_READ_PATH = "/api/local-live/read";
export const LIVE_SEND_PATH = "/api/local-live/send";

export type LocalLiveHandlerDeps = {
	trustedOrigins(): readonly string[];
	session(
		headers: Headers,
	): Promise<{ userId: string; sessionId: string } | null>;
	read: typeof liveRead;
	send: typeof sendToLocalChat;
};

export const localLiveDefaults: LocalLiveHandlerDeps = {
	trustedOrigins: trustedSocketOrigins,
	session: async (headers) => {
		const found = await readSession(headers);
		return found
			? { userId: found.user.id, sessionId: found.session.id }
			: null;
	},
	read: liveRead,
	send: sendToLocalChat,
};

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
	if (path !== LIVE_READ_PATH && path !== LIVE_SEND_PATH) return null;
	if (request.method !== "POST") return new Response(null, { status: 405 });
	if (
		!socketOriginAllowed(request.headers.get("origin"), deps.trustedOrigins())
	)
		return refuse(403, "origin");
	const session = await deps.session(request.headers);
	if (!session) return refuse(401, "sign-in");
	let body: Record<string, unknown>;
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return refuse(400, "bad-request");
	}
	const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
	if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return refuse(400, "bad-request");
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
		op: typeof body.op === "string" ? body.op : "",
		args: body.args ?? {},
		viewer: {
			id: await viewerId(session.sessionId),
			label: viewerLabel(request.headers.get("user-agent")),
		},
	});
}
