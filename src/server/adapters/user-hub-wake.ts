/**
 * Who is waiting for a user's hub to change, in this process. The hub's
 * Postgres tables bump a version per change; a tab's socket used to find it by
 * polling every 3 s (15 s idle), so a finished reply waited up to that long.
 * On the origin a Postgres notification (user-hub-store.ts) wakes the sockets
 * here at once; the poll stays as the fallback. Plain data and callbacks: no
 * database and no Worker API, so a Worker simply has no one to wake.
 */
const listeners = new Map<string, Set<() => void>>();

/** Calls `wake` whenever this user's hub changes; the returned function stops it. */
export function onUserHubWake(userId: string, wake: () => void): () => void {
	let set = listeners.get(userId);
	if (!set) {
		set = new Set();
		listeners.set(userId, set);
	}
	set.add(wake);
	return () => {
		const current = listeners.get(userId);
		if (!current) return;
		current.delete(wake);
		if (!current.size) listeners.delete(userId);
	};
}

/** Wakes this user's listeners; one that throws does not stop the others. */
export function wakeUserHub(userId: string): void {
	for (const wake of [...(listeners.get(userId) ?? [])]) {
		try {
			wake();
		} catch {}
	}
}
