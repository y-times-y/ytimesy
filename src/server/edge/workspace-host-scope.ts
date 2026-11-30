import { withDatabaseScope } from "../adapters/database-scope";

/**
 * Runs each workspace host database call in its own request scope. The edge
 * reaches Postgres through Hyperdrive, which does not speak TLS, so the scope
 * gets `null` for its certificate: left out, it falls back to the
 * environment's DATABASE_SSL_CA and asks Hyperdrive for TLS ("The server does
 * not support SSL connections"). Every other edge route passes null too.
 */
export function workspaceHostScope(connectionString: string) {
	return <A extends unknown[], T>(run: (...args: A) => Promise<T>) =>
		(...args: A) =>
			withDatabaseScope(connectionString, () => run(...args), null);
}
