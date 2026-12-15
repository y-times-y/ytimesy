import type { ComputerListAnswer as ComputerList } from "#/domain/computer-sidebar";

/**
 * The browser's last known list of each of the signed-in user's computers
 * (every row the page read: titles, states, project groups and
 * folder names, never a path), so the section shows at once on the next visit
 * while the computer is asked again in the background. Keyed by the computer's
 * id: the page asks only for computers the server lists for the signed-in
 * user, so no one else's list is ever shown. Sign-out clears it. Every storage
 * call may fail (private mode, blocked storage): the cache then misses.
 */

const PREFIX = "ytimesy:computer-list:v1:";
/** Every row the page reads (computer-list-query.ts: five pages of 100), so a second visit lists them all at once. */
const KEPT_ROWS = 500;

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
	const { next, ...read } = list;
	const cut = read.rows.length > KEPT_ROWS;
	// Each project's Super agent stays whatever its age (the sidebar lists it under its project).
	const rows = cut
		? [
				...read.rows.slice(0, KEPT_ROWS),
				...read.rows.slice(KEPT_ROWS).filter((row) => row.role === "y2"),
			]
		: read.rows;
	try {
		storage()?.setItem(
			PREFIX + deviceId,
			JSON.stringify({
				savedAt: now,
				// Never the computer's cursor (the page reads from the start again);
				// only that the list goes on past what is kept, so the count says "N+".
				list: { ...read, rows, ...(next || cut ? { next: "more" } : {}) },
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
