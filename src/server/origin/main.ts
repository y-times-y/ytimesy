import { z } from "zod";
import { closeDatabase, processDatabasePool } from "../adapters/database";
import { runsAsEntrypoint } from "./entrypoint";
import { createOrigin } from "./server";

/**
 * The origin's own settings (everything else the handlers read is the edge
 * Worker's secrets, from the same environment):
 *
 *   DATABASE_URL            the Supabase pooler, SESSION mode (port 5432)
 *   DATABASE_POOL_MAX       the process pool's cap (one pool, shared by every socket)
 *   YTIMESY_EDGE_URL        the edge Worker's public URL (shim and DO-held paths)
 *   ORIGIN_SHIM_SECRET      32+ characters, the same value as on the Worker
 *   ORIGIN_PORT / ORIGIN_HOST  listen address (default 0.0.0.0:8787)
 *   ORIGIN_DRAIN_MS         how long a shutdown waits for requests (default 15000)
 *   BUILD_ID                reported by /healthz
 */
const settings = z.object({
	YTIMESY_EDGE_URL: z.string().url(),
	ORIGIN_SHIM_SECRET: z.string().min(32),
	ORIGIN_PORT: z.coerce.number().int().min(1).max(65535).default(8787),
	ORIGIN_HOST: z.string().default("0.0.0.0"),
	ORIGIN_DRAIN_MS: z.coerce.number().int().min(0).max(120_000).default(15_000),
	BUILD_ID: z.string().optional(),
});

export async function main(env: NodeJS.ProcessEnv = process.env) {
	const config = settings.parse(env);
	const origin = createOrigin({
		env,
		pool: processDatabasePool(),
		edgeUrl: config.YTIMESY_EDGE_URL,
		shimSecret: config.ORIGIN_SHIM_SECRET,
		build: config.BUILD_ID,
	});
	const port = await origin.listen(config.ORIGIN_PORT, config.ORIGIN_HOST);
	console.info("origin listening", { port });
	let stopping = false;
	const stop = (signal: string) => {
		if (stopping) return;
		stopping = true;
		console.info("origin draining", { signal });
		void origin
			.shutdown(config.ORIGIN_DRAIN_MS)
			.then(() => closeDatabase())
			.finally(() => process.exit(0));
	};
	process.on("SIGTERM", () => stop("SIGTERM"));
	process.on("SIGINT", () => stop("SIGINT"));
	return origin;
}

if (runsAsEntrypoint(import.meta.url, process.argv[1])) void main();
