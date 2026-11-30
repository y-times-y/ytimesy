import { walBudgetBytesPerMinute } from "#/domain/write-pressure";
import { createWritePressure } from "../services/write-pressure";
import { database } from "./database";
import { alertOwner } from "./owner-alerts";

/** The database's cumulative log counter (pg_stat_wal.wal_bytes), in bytes. */
export async function readWalCounter() {
	const result = await database().query<{ wal_bytes: string }>(
		"select wal_bytes::text as wal_bytes from pg_stat_wal",
	);
	const bytes = Number(result.rows[0]?.wal_bytes);
	if (!Number.isFinite(bytes))
		throw new Error("pg_stat_wal answered no counter.");
	return bytes;
}

/**
 * The one shared reading for this isolate (domain/write-pressure.ts): every
 * progress writer asks it how long to wait, and the turn's own write feeds
 * it. The budget is YTIMESY_WAL_BUDGET_MB_PER_MIN (default 12).
 */
export const writePressure = createWritePressure({
	readCounter: readWalCounter,
	budget: () => walBudgetBytesPerMinute(process.env),
	alert: (alert) => alertOwner(alert),
});
