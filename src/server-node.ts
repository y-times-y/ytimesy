import webEntry from "./server";
import { startOrigin } from "./server/node/origin";

/**
 * Server entry of the Node build (YTIMESY_TARGET=node, vite.config.ts): the
 * web app's own entry unchanged, plus `startNodeOrigin`, which `.output/server/index.mjs`
 * calls. The origin lives in this bundle so its request-scoped state is the
 * app's own.
 */
export default webEntry;

export function startNodeOrigin(env: Record<string, string | undefined>) {
	return startOrigin({
		env,
		webFetch: (request) =>
			(webEntry.fetch as (request: Request) => Promise<Response>)(request),
	});
}
