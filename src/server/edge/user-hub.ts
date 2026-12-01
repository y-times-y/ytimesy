import { DurableObject } from "cloudflare:workers";
import type { EdgeExecutorEnvironment } from "./environment";

/**
 * Empty shell. A user's hub (their chats' turn status pushed to open tabs,
 * change signals, the month's usage) was one instance of this class per
 * user, billed for wall time. It is Postgres tables now (user-hub-store.ts),
 * and a tab's socket is served by the web Worker (user-hub-viewer.ts). The
 * class and its binding stay because deleting a Durable Object class needs a
 * migration the infra guard refuses. A socket an older version left open
 * closes at its next message and the tab reconnects to the web Worker.
 */
export class UserHub extends DurableObject<EdgeExecutorEnvironment> {
	webSocketMessage(socket: WebSocket) {
		try {
			socket.close(1000, "moved");
		} catch {}
	}
}
