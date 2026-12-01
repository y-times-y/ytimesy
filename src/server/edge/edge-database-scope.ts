import { scopedDatabase, withDatabaseScope } from "../adapters/database-scope";
import type { EdgeExecutorEnvironment } from "./environment";

/**
 * Runs `run` in this invocation's database scope, or in a new one when it has
 * none (a chat object's note, a request that never opened a database).
 */
export function inEdgeScope<T>(
	env: Pick<EdgeExecutorEnvironment, "HYPERDRIVE">,
	run: () => Promise<T>,
): Promise<T> {
	return scopedDatabase()
		? run()
		: withDatabaseScope(env.HYPERDRIVE.connectionString, run, null);
}
