import Storage from "expo-sqlite/kv-store";

/**
 * What the app shows before the network answers: the last lists, the last
 * turns of opened chats, drafts and seen marks. Read synchronously, so the
 * first frame already has them. Everything here is one account's: signing out
 * clears it all.
 */
export function readStored<T>(key: string): T | null {
	try {
		const text = wanted.has(key) ? wanted.get(key) : Storage.getItemSync(key);
		return text == null ? null : (JSON.parse(text) as T);
	} catch {
		return null;
	}
}

/** What each key should hold once the disk has caught up; null is nothing. */
const wanted = new Map<string, string | null>();
let writing: Promise<void> | null = null;

/**
 * One write at a time. Begun together they finish in any order, or lock each
 * other out, and fast typing lost its last letters.
 */
async function writeAll() {
	for (const [key] of wanted) {
		const text = wanted.get(key) ?? null;
		try {
			await (text === null
				? Storage.removeItem(key)
				: Storage.setItem(key, text));
		} catch {
			// A full disk costs the next cold start its speed, nothing more.
		}
		// Changed meanwhile: it goes to the back of the line.
		const now = wanted.get(key) ?? null;
		wanted.delete(key);
		if (now !== text) wanted.set(key, now);
	}
	writing = null;
}

function want(key: string, text: string | null) {
	wanted.set(key, text);
	writing ??= writeAll();
}

export const writeStored = (key: string, value: unknown) =>
	want(key, JSON.stringify(value));

export const removeStored = (key: string) => want(key, null);

/** Before a restart: everything is on the disk, or it has had long enough. */
export const finishWriting = (longestMs = 1_000) =>
	Promise.race([
		writing,
		new Promise<void>((done) => setTimeout(done, longestMs)),
	]);

/** Before anything else runs: the app is about to close. */
export function writeStoredNow(key: string, value: unknown) {
	try {
		Storage.setItemSync(key, JSON.stringify(value));
	} catch {
		// Nothing more can be done here.
	}
}

export function clearStored() {
	// A write already on its way may land after this: it is taken out again.
	for (const key of wanted.keys()) wanted.set(key, null);
	Storage.clearSync();
}
