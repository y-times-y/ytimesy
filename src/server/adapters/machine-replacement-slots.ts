import { database } from "./database";

/** Replacement machines made at once, across all isolates. */
export const MAX_CONCURRENT_REPLACEMENTS = 2;
const SLOT_SECONDS = 180;

/**
 * Takes one of the shared replacement slots for `holder`, or null when all are
 * held. Each slot row is claimed by one atomic insert-or-take-over-expired
 * statement, so two isolates can never hold the same slot. Bookkeeping never
 * blocks the user: a database failure grants the slot (the caller's own
 * checks still apply).
 */
export async function acquireReplacementSlot(
	holder: string,
	max = MAX_CONCURRENT_REPLACEMENTS,
): Promise<number | null> {
	try {
		for (let slot = 1; slot <= max; slot++) {
			const result = await database().query(
				`insert into machine_replacement_slot(slot,holder,expires_at)
				 values($1,$2, now() + make_interval(secs => $3))
				 on conflict (slot) do update set holder=excluded.holder, expires_at=excluded.expires_at
				 where machine_replacement_slot.expires_at < now()
				 returning slot`,
				[slot, holder, SLOT_SECONDS],
			);
			if (result.rows.length) return slot;
		}
		return null;
	} catch {
		console.warn("Replacement slot unavailable; allowing.");
		return 0;
	}
}

export async function releaseReplacementSlot(slot: number, holder: string) {
	if (slot < 1) return;
	await database()
		.query("delete from machine_replacement_slot where slot=$1 and holder=$2", [
			slot,
			holder,
		])
		.catch(() => undefined);
}
