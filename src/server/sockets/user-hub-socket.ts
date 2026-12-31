import { USER_HUB_PATH, userHubEnabledFor } from "#/domain/user-hub";
import { BUILD_ID } from "#/lib/build-id";
import { socketPair, upgradeResponse } from "#/realtime/socket-upgrade";
import { startAfterResponse } from "../adapters/after-response";
import { noteHere } from "../adapters/person-presence";
import { readHub, readHubSeq } from "../adapters/user-hub-store";
import { onUserHubWake } from "../adapters/user-hub-wake";
import { requireUser } from "../auth/auth";
import { shortAnswerCache } from "../services/short-answer";
import type { ClientSocket } from "./client-socket";
import {
	SOCKET_ORIGIN_REFUSED,
	socketOriginAllowed,
	trustedSocketOrigins,
} from "./socket-origin";
import {
	type HubViewerReads,
	MAX_HUB_VIEWERS,
	runHubViewer,
} from "./user-hub-viewer";
import { standardClientSocket } from "./web-socket";

/** YTIMESY_USER_HUB_USERS: user ids (comma separated) or `*`; empty, nobody. */
export function userHubEnabled(userId: string | undefined) {
	return userHubEnabledFor(process.env.YTIMESY_USER_HUB_USERS, userId);
}

/** What the handler needs from the platform and the database; tests replace it. */
export type UserHubSocketDeps = {
	trustedOrigins(): readonly string[];
	requireUser(headers: Headers): Promise<{ id: string }>;
	enabled(userId: string): boolean;
	readsFor(userId: string): HubViewerReads;
	accept(): { client: unknown; server: ClientSocket };
	upgrade(client: unknown): Response;
	/** Keeps the request (and its database scope) open until `work` settles. */
	hold(work: Promise<unknown>): void;
	/** Wakes the user's sockets when their hub changes (the origin's Postgres notification); a Worker has no one to call it. */
	subscribe(userId: string, wake: () => void): () => void;
	build: string;
};

const sharedSeq = shortAnswerCache<number>({ ttlMs: 1_000, maxEntries: 500 });

export const userHubSocketDefaults: UserHubSocketDeps = {
	trustedOrigins: trustedSocketOrigins,
	requireUser: (headers) => requireUser(headers),
	enabled: userHubEnabled,
	readsFor: (userId) => ({
		// A user's tabs in this isolate share one version read per second.
		seq: () => sharedSeq.read(userId, () => readHubSeq(userId)),
		read: (after) => readHub(userId, after),
		here: (here) => noteHere(userId, here),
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
	subscribe: onUserHubWake,
	build: BUILD_ID,
};

/** Hub sockets per user in this isolate (a Worker has no room shared across isolates). */
const open = new Map<string, number>();

/**
 * A signed-in tab's hub socket (`/api/user/live`), served by the web Worker
 * from Postgres (user-hub-viewer.ts): it checks the user once, accepts the
 * browser's WebSocket itself and polls the user's hub version while it is
 * open. No Durable Object holds it. A user without the flag gets 404.
 */
export async function handleUserHubSocket(
	request: Request,
	deps: UserHubSocketDeps = userHubSocketDefaults,
): Promise<Response | null> {
	if (new URL(request.url).pathname !== USER_HUB_PATH) return null;
	if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
		return new Response(null, { status: 426 });
	if (
		!socketOriginAllowed(request.headers.get("origin"), deps.trustedOrigins())
	)
		return new Response(SOCKET_ORIGIN_REFUSED, { status: 403 });
	try {
		const user = await deps.requireUser(request.headers);
		if (!deps.enabled(user.id)) return new Response(null, { status: 404 });
		const count = open.get(user.id) ?? 0;
		if (count >= MAX_HUB_VIEWERS) return new Response(null, { status: 429 });
		const { client, server } = deps.accept();
		open.set(user.id, count + 1);
		deps.hold(
			runHubViewer(
				server,
				deps.readsFor(user.id),
				deps.build,
				undefined,
				undefined,
				(end) => console.info("user hub socket ended", { ...end }),
				(wake) => deps.subscribe(user.id, wake),
			)
				.catch(() => {})
				.finally(() => {
					const left = (open.get(user.id) ?? 1) - 1;
					if (left > 0) open.set(user.id, left);
					else open.delete(user.id);
				}),
		);
		return deps.upgrade(client);
	} catch (error) {
		if (error instanceof Response) return error;
		return new Response(null, { status: 503 });
	}
}
