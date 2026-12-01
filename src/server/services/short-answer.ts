/**
 * One read shared by identical callers: concurrent calls with the same key
 * share one promise, and a settled answer is reused for `ttlMs`. Failures are
 * never kept. `forgetAll` drops everything (a write just changed the data).
 */
export function shortAnswerCache<T>({
	ttlMs,
	maxEntries = 200,
	now = Date.now,
}: {
	ttlMs: number;
	maxEntries?: number;
	now?: () => number;
}) {
	const entries = new Map<
		string,
		{ readonly answer: Promise<T>; expiresAt: number }
	>();
	return {
		read(
			key: string,
			load: () => Promise<T>,
			/** False: the answer is shared while it loads but not kept after. */
			keep: (answer: T) => boolean = () => true,
		): Promise<T> {
			const hit = entries.get(key);
			if (hit && hit.expiresAt > now()) return hit.answer;
			entries.delete(key);
			while (entries.size >= maxEntries) {
				const oldest = entries.keys().next().value;
				if (oldest === undefined) break;
				entries.delete(oldest);
			}
			const answer = load();
			// Shared while it loads; kept for the TTL after it settles.
			const entry = { answer, expiresAt: Number.POSITIVE_INFINITY };
			entries.set(key, entry);
			answer.then(
				(value) => {
					if (keep(value)) entry.expiresAt = now() + ttlMs;
					else if (entries.get(key) === entry) entries.delete(key);
				},
				() => {
					if (entries.get(key) === entry) entries.delete(key);
				},
			);
			return answer;
		},
		forgetAll() {
			entries.clear();
		},
	};
}
