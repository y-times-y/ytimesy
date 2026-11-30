/**
 * Every Postgres advisory-lock key the server takes, in one place. Two jobs
 * that share a key block each other: the lease sweep once reused the usage
 * ledger's key, so a sweep that ran for two minutes (it appends to a 13 MB
 * chat) would have made every machine start and turn admission wait behind
 * it. advisory-locks.test.ts fails on a duplicate key and on a raw number
 * used instead of a name from here.
 */
export const ADVISORY_LOCKS = {
	/** The admission claim for queued turns (try-lock: a loser does nothing). */
	admissionClaim: 81738419,
	/** The infrastructure usage ledger and the provider statements (blocking, short). */
	usageLedger: 81738420,
	/** The stale-lease sweep (try-lock: a second sweep does nothing). */
	leaseSweep: 81738421,
} as const;
