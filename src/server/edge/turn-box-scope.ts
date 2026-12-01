import type { BackgroundJob } from "#/domain/background-job";
import { withBackgroundJobDispatcher } from "../adapters/background-job-dispatch";
import {
	openDatabaseScope,
	withDatabaseScope,
} from "../adapters/database-scope";

/**
 * One box request's scope: its own database scope and the edge's background
 * job binding, as a step in the chat's object has. Without the binding a job
 * a port starts (a helper's steering message, a peer message, a checkpoint)
 * fell back to pg-boss, which the Worker does not have: every agent_send
 * from a turn on a box failed with 503 "pg-boss is not installed"
 * (2026-11-23).
 */
export function turnBoxRequestScope(
	connectionString: string,
	dispatch: (job: BackgroundJob) => Promise<void>,
) {
	return <T>(run: () => Promise<T>) =>
		withDatabaseScope(
			connectionString,
			() => withBackgroundJobDispatcher(dispatch, run),
			null,
		);
}

/** Idle connections of a socket's scope close after this long (its traffic is a message every few hundred ms). */
const SOCKET_SCOPE_IDLE_MS = 30_000;
/** Calls of one socket that may query at once (the tunnel runs up to 32 calls beside the in-order messages). */
const SOCKET_SCOPE_CONNECTIONS = 4;

/**
 * A box socket's own scope: one database pool for the socket's whole life
 * (the Worker is billed CPU for every connection it opens, and each read or
 * write used to open one). `scope` has the shape of turnBoxRequestScope's;
 * `close` ends the pool when the socket closes. Lease checks, revocation and
 * fencing are still queries per message: only the connection is shared.
 */
export function turnBoxSocketScope(
	connectionString: string,
	dispatch: (job: BackgroundJob) => Promise<void>,
) {
	const opened = openDatabaseScope(connectionString, null, {
		max: SOCKET_SCOPE_CONNECTIONS,
		idleTimeoutMillis: SOCKET_SCOPE_IDLE_MS,
	});
	return {
		scope: <T>(run: () => Promise<T>) =>
			opened.run(() => withBackgroundJobDispatcher(dispatch, run)),
		close: () => opened.close(),
	};
}
