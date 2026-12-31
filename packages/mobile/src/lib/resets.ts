const HOUR = 3_600_000;

/** "in 20 min", "in 2 h", "in 3 days"; null when it has passed or is not known. */
export function resetsIn(at: number | null, now: number): string | null {
	const left = at === null ? 0 : at - now;
	if (left < 30_000) return null;
	if (left < HOUR) return `in ${Math.max(1, Math.round(left / 60_000))} min`;
	const hours = Math.round(left / HOUR);
	if (hours < 48) return `in ${hours} h`;
	return `in ${Math.round(hours / 24)} days`;
}
