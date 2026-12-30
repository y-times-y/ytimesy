// Pure helpers for sizing the local Postgres (no I/O).

const UNITS: Record<string, number> = {
	b: 1,
	k: 1024,
	kb: 1024,
	kib: 1024,
	m: 1024 ** 2,
	mb: 1024 ** 2,
	mib: 1024 ** 2,
	g: 1024 ** 3,
	gb: 1024 ** 3,
	gib: 1024 ** 3,
};

/** "1g", "512m", "1.5GiB", "300MB" to bytes. */
export function parseMemory(text: string): number {
	const match = /^\s*([0-9]+(?:\.[0-9]+)?)\s*([a-zA-Z]*)\s*$/.exec(text);
	if (!match) throw new Error(`Cannot read the memory size "${text}".`);
	const unit = UNITS[match[2].toLowerCase() || "b"];
	if (unit === undefined) throw new Error(`Unknown memory unit "${match[2]}".`);
	return Math.round(Number(match[1]) * unit);
}

const mb = (bytes: number) => Math.max(1, Math.floor(bytes / 1024 ** 2));

/**
 * `-c name=value` settings scaled to the container's memory the way a managed
 * Postgres sizes them (shared_buffers a quarter of memory, cache size three
 * quarters); everything else stays at the Postgres 17 default, as on Supabase
 * (autovacuum, checkpoint_timeout 5 min, max_wal_size 1 GB).
 */
export function postgresSettings(memoryBytes: number, maxConnections: number) {
	return [
		`max_connections=${maxConnections}`,
		`shared_buffers=${mb(memoryBytes / 4)}MB`,
		`effective_cache_size=${mb((memoryBytes * 3) / 4)}MB`,
		`maintenance_work_mem=${Math.min(256, mb(memoryBytes / 16))}MB`,
		"work_mem=5MB",
		// Off in production too (read 2026-12-29). On, the image compiled the
		// query that opens a chat every time: 280 ms instead of 10.
		"jit=off",
		"track_io_timing=on",
		"log_autovacuum_min_duration=0",
		"shared_preload_libraries=pg_stat_statements",
		"pg_stat_statements.track=all",
	];
}
