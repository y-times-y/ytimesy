/**
 * The database's write budget, so that no amount of use can exhaust it.
 *
 * Postgres counts every byte it writes to its log (WAL) in one cumulative
 * counter (pg_stat_wal.wal_bytes). On 2026-11-29 that counter showed 309 GB
 * since 2026-10-27 on a database under 1 GB: progress writes rebuild a whole
 * chat on every step, so a long chat costs megabytes per write, and Supabase
 * warned about its Disk IO budget. Slowing each turn on its own
 * (turn-progress-writer.ts) does not bound the total: ten turns write ten
 * times as much. This is the global limit: the log's rate, measured by the
 * counter itself, scales how often every progress writer may write. Under the
 * budget nothing changes; over it every writer slows by the same factor, so
 * the total stays bounded however many turns or users there are, and a busy
 * system gets slower live updates, never a full database.
 */

/** Megabytes of log a minute the database may take before writers slow down (the long-run average was about 6). */
export const DEFAULT_WAL_BUDGET_MB_PER_MIN = 12;

const MB = 1024 * 1024;

/** The budget in bytes a minute: YTIMESY_WAL_BUDGET_MB_PER_MIN when it is a number from 1 to 10,000, else the default. */
export function walBudgetBytesPerMinute(
	env: Readonly<Record<string, string | undefined>>,
) {
	const configured = Number(env.YTIMESY_WAL_BUDGET_MB_PER_MIN);
	const megabytes =
		Number.isFinite(configured) && configured >= 1 && configured <= 10_000
			? configured
			: DEFAULT_WAL_BUDGET_MB_PER_MIN;
	return megabytes * MB;
}

/**
 * How many times longer than usual a progress write waits: 1 within the
 * budget, 2 up to twice it, 5 up to four times, 15 beyond. Anything that is
 * not a usable number slows nothing: measuring never makes things worse.
 */
export function pressureFactor(perMinute: number, budgetPerMinute: number) {
	if (!Number.isFinite(perMinute) || !Number.isFinite(budgetPerMinute))
		return 1;
	if (budgetPerMinute <= 0 || perMinute < 0) return 1;
	const ratio = perMinute / budgetPerMinute;
	if (ratio >= 4) return 15;
	if (ratio >= 2) return 5;
	if (ratio >= 1) return 2;
	return 1;
}

/** The last counter reading and the smoothed rate it gave. */
export type WritePressureState = {
	/** pg_stat_wal.wal_bytes at `at`. */
	readonly walBytes: number;
	/** Milliseconds since the epoch. */
	readonly at: number;
	/** Smoothed log bytes a minute. */
	readonly perMinute: number;
};

/** Samples closer than this say nothing about a rate. */
const MIN_SAMPLE_MS = 5_000;

/**
 * Folds a new counter reading into the smoothed rate. `smoothing` is the
 * weight of the newest interval (0.5: each reading counts half). A counter
 * that went backwards (a statistics reset) restarts the baseline without
 * changing the rate; a reading too close to the last one is ignored.
 */
export function nextWritePressure(
	state: WritePressureState,
	sample: { readonly walBytes: number; readonly at: number },
	smoothing: number,
): WritePressureState {
	const elapsed = sample.at - state.at;
	if (elapsed < MIN_SAMPLE_MS) return state;
	if (sample.walBytes < state.walBytes)
		return { ...state, walBytes: sample.walBytes, at: sample.at };
	const interval = ((sample.walBytes - state.walBytes) / elapsed) * 60_000;
	return {
		walBytes: sample.walBytes,
		at: sample.at,
		perMinute: state.perMinute * (1 - smoothing) + interval * smoothing,
	};
}
