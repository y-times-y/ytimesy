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
		"shared_preload_libraries=pg_stat_statements,auto_explain",
		// A few slow statements leave their plan in the log (slowestPlans).
		"auto_explain.log_min_duration=150ms",
		"auto_explain.sample_rate=0.05",
		"auto_explain.log_analyze=on",
		"auto_explain.log_buffers=on",
		"auto_explain.log_parameter_max_length=0",
		"pg_stat_statements.track=all",
	];
}

/**
 * The slowest run of each statement whose plan the server logged, slowest
 * first: a run that is too slow says where the time went, without another run.
 */
export function slowestPlans(log: string, count: number): string[] {
	const slowest = new Map<string, { ms: number; text: string }>();
	for (const entry of log.split(/^(?=\d{4}-\d\d-\d\d \S+ \S+ \[\d+\])/m)) {
		const plan = /LOG: {2}duration: ([\d.]+) ms {2}plan:\s*([\s\S]*)/.exec(
			entry,
		);
		if (!plan) continue;
		const ms = Number(plan[1]);
		const statement = plan[2].replace(/\s+/g, " ").slice(0, 90);
		if ((slowest.get(statement)?.ms ?? 0) < ms)
			slowest.set(statement, { ms, text: plan[2] });
	}
	return [...slowest.entries()]
		.sort(([, a], [, b]) => b.ms - a.ms)
		.slice(0, count)
		.map(([statement, { ms, text }]) => {
			// The plan starts at the first line with a cost, after the statement.
			const lines = text.split("\n");
			const start = lines.findIndex((line) => /\(cost=/.test(line));
			return `${ms.toFixed(0)} ms  ${statement}\n${lines
				.slice(Math.max(start, 0))
				.map((line) => line.slice(0, 220))
				.join("\n")}`;
		});
}
