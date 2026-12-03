import webEntry from "./server";
import { Client } from "pg";
import { processDatabaseConnectionOptions } from "./server/adapters/database";
import { wakeUserHub } from "./server/adapters/user-hub-wake";
import { startOrigin } from "./server/node/origin";
import { startUserHubListener } from "./server/node/user-hub-listener";

/**
 * Server entry of the Node build (YTIMESY_TARGET=node, vite.config.ts): the
 * web app's own entry unchanged, plus `startNodeOrigin`, which `.output/server/index.mjs`
 * calls. The origin lives in this bundle so its request-scoped state is the
 * app's own.
 */
export default webEntry;

export async function startNodeOrigin(env: Record<string, string | undefined>) {
	const origin = await startOrigin({
		env,
		webFetch: (request) =>
			(webEntry.fetch as (request: Request) => Promise<Response>)(request),
	});
	// A tab's hub socket hears a turn's change at once (a Postgres notification
	// wakes it) instead of at its next 3 s poll. Only where the hub is on.
	if (!env.YTIMESY_USER_HUB_USERS?.trim() || !env.DATABASE_URL) return origin;
	const listener = startUserHubListener({
		connect: () => new Client(processDatabaseConnectionOptions()),
		onWake: wakeUserHub,
	});
	return {
		...origin,
		async close() {
			await listener.stop();
			await origin.close();
		},
	};
}
