import type { ComputerList } from "#/features/sessions/web-live-source";

/**
 * The browser's last known list of each of the signed-in user's computers
 * (the Computers section's first page: titles, states, project groups and
 * folder names, never a path), so the section shows at once on the next visit
 * while the computer is asked again in the background. Keyed by the computer's
 * id: the page asks only for computers the server lists for the signed-in
 * user, so no one else's list is ever shown. Sign-out clears it. Every storage
 * call may fail (private mode, blocked storage): the cache then misses.
 */

const PREFIX = "ytimesy:computer-list:v1:";
/** The section shows the first page only. */
const KEPT_ROWS = 50;

type Saved = { readonly list: ComputerList; readonly savedAt: number };

function storage(): Storage | null {
	try {
		return typeof window === "undefined" ? null : window.localStorage;
	} catch {
		return null;
	}
}

function isList(value: unknown): value is ComputerList {
	const list = value as ComputerList | null;
	return (
		typeof list === "object" &&
		list !== null &&
		Array.isArray(list.rows) &&
		Array.isArray(list.groups) &&
		Array.isArray(list.folders)
	);
}

export function readComputerList(deviceId: string): Saved | null {
	try {
		const raw = storage()?.getItem(PREFIX + deviceId);
		if (!raw) return null;
		const saved = JSON.parse(raw) as Partial<Saved>;
		if (typeof saved.savedAt !== "number" || !isList(saved.list)) return null;
		return { list: saved.list, savedAt: saved.savedAt };
	} catch {
		return null;
	}
}

export function saveComputerList(
	deviceId: string,
	list: ComputerList,
	now = Date.now(),
) {
	const { next: _next, ...first } = list;
	try {
		storage()?.setItem(
			PREFIX + deviceId,
			JSON.stringify({
				savedAt: now,
				list: { ...first, rows: first.rows.slice(0, KEPT_ROWS) },
			} satisfies Saved),
		);
	} catch {
		// Full or blocked: the next visit reads the computer as before.
	}
}

/** Signing out leaves no computer's list in this browser. */
export function clearComputerLists() {
	try {
		const store = storage();
		if (!store) return;
		const keys: string[] = [];
		for (let index = 0; index < store.length; index++) {
			const key = store.key(index);
			if (key?.startsWith(PREFIX)) keys.push(key);
		}
		for (const key of keys) store.removeItem(key);
	} catch {}
}
