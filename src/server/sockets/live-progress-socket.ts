import { z } from "zod";
import type { ConversationSnapshot } from "#/domain/conversation-delivery";
import { LIVE_PROGRESS_PATH } from "#/domain/live-progress-socket";
import { socketPair, upgradeResponse } from "#/realtime/socket-upgrade";
import { startAfterResponse } from "../adapters/after-response";
import {
	conversationDeliveryState,
	conversationSnapshot,
	conversationUpdateSince,
} from "../adapters/conversation-delivery";
import { requireUser } from "../auth/auth";
import { watchableChatSnapshot } from "../services/session-progress";
import type { ClientSocket } from "./client-socket";
import {
	type LiveViewerReads,
	MAX_LIVE_VIEWERS,
	runLiveViewer,
} from "./live-progress-viewer";
import {
	SOCKET_ORIGIN_REFUSED,
	socketOriginAllowed,
	trustedSocketOrigins,
} from "./socket-origin";
import { standardClientSocket } from "./web-socket";

const selection = z.object({
	projectId: z.string().uuid(),
	sessionId: z.string().uuid(),
});

/** What the handler needs from the platform and the database; tests replace it. */
export type LiveSocketDeps = {
	trustedOrigins(): readonly string[];
	requireUser(headers: Headers): Promise<{ id: string }>;
	watchableSnapshot(input: {
		userId: string;
		projectId: string;
		sessionId: string;
	}): Promise<ConversationSnapshot | null>;
	readsFor(userId: string, sessionId: string): LiveViewerReads;
	accept(): { client: unknown; server: ClientSocket };
	upgrade(client: unknown): Response;
	/** Keeps the request (and its database scope) open until `work` settles. */
	hold(work: Promise<unknown>): void;
};

export const liveSocketDefaults: LiveSocketDeps = {
	trustedOrigins: trustedSocketOrigins,
	requireUser: (headers) => requireUser(headers),
	watchableSnapshot: watchableChatSnapshot,
	readsFor: (userId, sessionId) => ({
		state: () => conversationDeliveryState(userId, sessionId),
		snapshot: () => conversationSnapshot(userId, sessionId),
		updateSince: (since) => conversationUpdateSince(userId, sessionId, since),
	}),
	accept() {
		const { client, server } = socketPair();
		server.accept();
		return { client, server: standardClientSocket(server as never) };
	},
	upgrade: upgradeResponse,
	hold: (work) => {
		startAfterResponse(() => work);
	},
};

/** Viewers per chat in this isolate (a Worker has no room shared across isolates). */
const viewers = new Map<string, number>();

/**
 * The open chat's live progress socket, served by the web Worker from
 * Postgres: it checks who may watch the chat (the same rule as
 * /api/agent/progress), accepts the browser's WebSocket itself and polls the
 * chat's revision while it is open (live-progress-viewer.ts). No Durable
 * Object holds it.
 */
export async function handleLiveProgressSocket(
	request: Request,
	deps: LiveSocketDeps = liveSocketDefaults,
): Promise<Response | null> {
	const url = new URL(request.url);
	if (url.pathname !== LIVE_PROGRESS_PATH) return null;
	if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
		return new Response(null, { status: 426 });
	if (
		!socketOriginAllowed(request.headers.get("origin"), deps.trustedOrigins())
	)
		return new Response(SOCKET_ORIGIN_REFUSED, { status: 403 });
	try {
		const user = await deps.requireUser(request.headers);
		const scope = selection.parse(Object.fromEntries(url.searchParams));
		const snapshot = await deps.watchableSnapshot({
			...scope,
			userId: user.id,
		});
		if (!snapshot) return new Response(null, { status: 404 });
		const open = viewers.get(scope.sessionId) ?? 0;
		if (open >= MAX_LIVE_VIEWERS) return new Response(null, { status: 429 });
		const { client, server } = deps.accept();
		viewers.set(scope.sessionId, open + 1);
		deps.hold(
			runLiveViewer(server, snapshot, deps.readsFor(user.id, scope.sessionId))
				.catch(() => {})
				.finally(() => {
					const left = (viewers.get(scope.sessionId) ?? 1) - 1;
					if (left > 0) viewers.set(scope.sessionId, left);
					else viewers.delete(scope.sessionId);
				}),
		);
		return deps.upgrade(client);
	} catch (error) {
		if (error instanceof Response) return error;
		return new Response(null, {
			status: error instanceof z.ZodError ? 400 : 503,
		});
	}
}
