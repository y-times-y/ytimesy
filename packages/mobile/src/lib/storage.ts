import Storage from "expo-sqlite/kv-store";

/**
 * What the app shows before the network answers: the last lists, the last
 * turns of opened chats, drafts and seen marks. Read synchronously, so the
 * first frame already has them. Everything here is one account's: signing out
 * clears it all.
 */
export function readStored<T>(key: string): T | null {
	try {
		const text = Storage.getItemSync(key);
		return text === null ? null : (JSON.parse(text) as T);
	} catch {
		return null;
	}
}

export function writeStored(key: string, value: unknown) {
	// A full disk costs the next cold start its speed, nothing more.
	void Storage.setItem(key, JSON.stringify(value)).catch(() => undefined);
}

/** Before anything else runs: the app is about to close. */
export function writeStoredNow(key: string, value: unknown) {
	try {
		Storage.setItemSync(key, JSON.stringify(value));
	} catch {
		// Nothing more can be done here.
	}
}

export function removeStored(key: string) {
	void Storage.removeItem(key).catch(() => undefined);
}

export function clearStored() {
	Storage.clearSync();
}
