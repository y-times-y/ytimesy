import type { OwnerAlert } from "#/domain/owner-alerts";
import { alertHour } from "#/domain/owner-alerts";
import {
	nextWritePressure,
	pressureFactor,
	type WritePressureState,
} from "#/domain/write-pressure";

/**
 * The database's write pressure as one number every progress writer reads
 * (see domain/write-pressure.ts for why): how many times longer than usual a
 * progress write waits. Each isolate keeps its own reading of the database's
 * cumulative log counter, taken at most every SAMPLE_EVERY_MS, inside a
 * write that is happening anyway, so it measures exactly while turns write
 * and needs no timer, table or cron. The counter is the whole cluster's, so
 * every isolate sees the same pressure whoever caused it.
 *
 * Bookkeeping never blocks: a failed reading changes nothing, and a reading
 * older than STALE_AFTER_MS counts as no pressure.
 */
const SAMPLE_EVERY_MS = 30_000;
const STALE_AFTER_MS = 5 * 60_000;
const SMOOTHING = 0.5;
/** Consecutive readings at a slowdown of 5x or more before the owner is told. */
const ALERT_AFTER_READINGS = 3;
const MB = 1024 * 1024;

export type WritePressureDeps = {
	/** pg_stat_wal.wal_bytes. */
	readonly readCounter: () => Promise<number>;
	readonly now?: () => number;
	/** The budget in bytes a minute. */
	readonly budget: () => number;
	readonly alert?: (alert: OwnerAlert) => Promise<unknown>;
	readonly log?: (message: string, fields: Record<string, unknown>) => void;
};

export function createWritePressure(deps: WritePressureDeps) {
	const now = deps.now ?? Date.now;
	const log = deps.log ?? ((message, fields) => console.warn(message, fields));
	let state: WritePressureState | undefined;
	let sampling = false;
	let lastFactor = 1;
	let hotReadings = 0;

	const factor = () => {
		if (!state || now() - state.at > STALE_AFTER_MS) return 1;
		return pressureFactor(state.perMinute, deps.budget());
	};

	const noteChange = () => {
		const current = factor();
		if (current !== lastFactor) {
			log("db.write_pressure", {
				factor: current,
				previous: lastFactor,
				logMbPerMinute: Math.round(((state?.perMinute ?? 0) / MB) * 10) / 10,
				budgetMbPerMinute: Math.round(deps.budget() / MB),
			});
			lastFactor = current;
		}
		hotReadings = current >= 5 ? hotReadings + 1 : 0;
		if (hotReadings === ALERT_AFTER_READINGS && deps.alert) {
			const perMinute = Math.round((state?.perMinute ?? 0) / MB);
			void deps
				.alert({
					kind: "write-pressure",
					key: alertHour(new Date(now())),
					subject:
						"Database writes are over budget: progress updates are slowed",
					text: `The database has been writing about ${perMinute} MB of log a minute for several minutes (budget ${Math.round(deps.budget() / MB)} MB). Every turn's progress writes now wait ${current} times longer, so chats update less often but the database stays usable. Look at pg_stat_statements ordered by wal_bytes: the usual cause is a very large chat being rewritten on every step.`,
				})
				.catch(() => {});
		}
	};

	return {
		/** How many times longer than usual a progress write waits now (1: not at all). */
		factor,
		/** Reads the counter if the last reading is old enough; never throws. */
		async sampleIfDue() {
			const at = now();
			if (sampling || (state && at - state.at < SAMPLE_EVERY_MS)) return;
			sampling = true;
			try {
				const walBytes = await deps.readCounter();
				if (!Number.isFinite(walBytes)) return;
				state = state
					? nextWritePressure(state, { walBytes, at }, SMOOTHING)
					: { walBytes, at, perMinute: 0 };
				noteChange();
			} catch {
				// Measuring must never fail the write it rides on.
			} finally {
				sampling = false;
			}
		},
	};
}
