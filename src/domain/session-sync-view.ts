/**
 * Keeping coding sessions up to date by themselves, as the page sees it:
 * whether it is on and when it last looked. Counts and times only; nothing
 * here is content and none of it goes to the server.
 */
export type SessionSyncStatus = {
	/** `null`: not decided yet (no first import has finished). Shown as off. */
	readonly enabled: boolean | null;
	readonly lastCheckedAt: number | null;
	readonly lastNew: number;
	readonly lastRefreshed: number;
	readonly lastSkipped: number;
	readonly checking: boolean;
};

export const IDLE_SYNC: SessionSyncStatus = {
	enabled: null,
	lastCheckedAt: null,
	lastNew: 0,
	lastRefreshed: 0,
	lastSkipped: 0,
	checking: false,
};

export const SYNC_LABEL = "Keep my coding sessions up to date";
export const SYNC_TOOLTIP =
	"Checks for new sessions on this computer and copies them here. Nothing is uploaded.";

/** "Last checked 2 minutes ago, 3 new" (or "... 1 updated"); null before the first check. */
export function lastCheckedLine(
	status: Pick<
		SessionSyncStatus,
		"lastCheckedAt" | "lastNew" | "lastRefreshed"
	>,
	now: number,
): string | null {
	if (status.lastCheckedAt === null) return null;
	const seconds = Math.max(0, Math.round((now - status.lastCheckedAt) / 1000));
	const ago =
		seconds < 45
			? "just now"
			: seconds < 90
				? "1 minute ago"
				: seconds < 3600
					? `${Math.round(seconds / 60)} minutes ago`
					: seconds < 86_400
						? `${Math.round(seconds / 3600)} hours ago`
						: `${Math.round(seconds / 86_400)} days ago`;
	const changed =
		status.lastNew > 0
			? `, ${status.lastNew} new`
			: status.lastRefreshed > 0
				? `, ${status.lastRefreshed} updated`
				: "";
	return `Last checked ${ago}${changed}`;
}
