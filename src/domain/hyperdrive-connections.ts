/**
 * How many connections Hyperdrive may hold to the production database (its
 * origin_connection_limit). Every query of the web Worker, the edge and the
 * boxes' ports waits for one of them. At 5 (the setting until 2026-11-29) a
 * query that ran in 0.03 ms in Postgres waited up to 4.5 s for a connection
 * while transcript writes (0.25 to 1.3 s each) held the others: sends,
 * queued-message controls and Stop took 1.5 to 6 s on the live build.
 *
 * The limit stays under what the database can serve: Supabase's
 * session-mode pooler (Supavisor) gives each Hyperdrive connection its own
 * backend, Micro compute allows 60 (3 reserved), and its other clients
 * (Supavisor's own, PostgREST, Storage, pg_cron, the exporter, pg_net) hold
 * about 15. A larger compute size raises max_connections and this ceiling.
 */
export const HYPERDRIVE_CONNECTION_TARGET = 15;

export function hyperdriveConnectionLimitProblem(input: {
	readonly limit: number;
	readonly maxConnections: number;
	readonly otherConnections: number;
}): string | null {
	if (!Number.isInteger(input.limit) || input.limit < 5)
		return "The limit must be a whole number of at least 5 (Hyperdrive's minimum).";
	// Reserved superuser slots and a margin of 5 for maintenance and spikes.
	const room = input.maxConnections - 3 - input.otherConnections - 5;
	if (input.limit > room)
		return `The database has room for ${Math.max(0, room)} more connections (max_connections ${input.maxConnections}, ${input.otherConnections} held by other clients); raise its compute size first.`;
	return null;
}
