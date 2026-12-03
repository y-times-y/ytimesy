/**
 * The data key's life (docs/design/local-first-chats.md, section 3.2): a random
 * key, wrapped by the OS keychain (Electron safeStorage, passed in as `wrap`
 * and `unwrap`, the async forms) AND by a recovery key the person saves once.
 * Either one opens the store; with neither, the history is gone. The wrapped
 * forms live in `keys.json` beside the database, never inside it.
 *
 * Main process only (safeStorage is not available in a worker): the runner
 * worker receives the unwrapped key in its start data and holds it in memory.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { formatRecoveryKey, open, parseRecoveryKey, seal } from "./crypto.ts";

export type KeyWrap = {
	wrap(data: Buffer): Promise<Buffer>;
	unwrap(sealed: Buffer): Promise<Buffer>;
};

type KeyFile = {
	version: 1;
	/** The data key under the keychain; null when the keychain was unavailable at creation. */
	keychain: string | null;
	/** The data key under the recovery key. */
	recoveryWrap: string;
	/** A known text sealed under the data key: proves a key before any row is read. */
	keyCheck: string;
	/** The person confirmed they saved the recovery key. Unset keeps asking at every start. */
	recoverySaved: boolean;
};

const CHECK_TEXT = "ytimesy-key-check";
const KEY_FILE = "keys.json";

function read(dir: string): KeyFile | null {
	try {
		const value = JSON.parse(fs.readFileSync(path.join(dir, KEY_FILE), "utf8"));
		return value?.version === 1 ? (value as KeyFile) : null;
	} catch {
		return null;
	}
}
function write(dir: string, file: KeyFile) {
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const target = path.join(dir, KEY_FILE);
	const temporary = `${target}.${process.pid}.tmp`;
	fs.writeFileSync(temporary, JSON.stringify(file), { mode: 0o600 });
	fs.renameSync(temporary, target);
}
const verified = (key: Buffer, file: KeyFile) => {
	try {
		return (
			open(
				key,
				Buffer.from(file.keyCheck, "base64"),
				"key-check",
			).toString() === CHECK_TEXT
		);
	} catch {
		return false;
	}
};

export type KeyringState =
	/** Nothing here yet: the first run creates the key and shows the recovery key. */
	| { readonly status: "new" }
	/** The key is open. `recoverySaved` false: the person has not confirmed saving the recovery key. */
	| {
			readonly status: "ready";
			readonly dataKey: Buffer;
			readonly recoverySaved: boolean;
	  }
	/** The keychain item is missing or was reset: only the recovery key opens the store. */
	| { readonly status: "locked" };

export async function loadKeyring(
	dir: string,
	keychain: KeyWrap,
): Promise<KeyringState> {
	const file = read(dir);
	if (!file) return { status: "new" };
	if (file.keychain) {
		try {
			const key = await keychain.unwrap(Buffer.from(file.keychain, "base64"));
			if (key.length === 32 && verified(key, file))
				return {
					status: "ready",
					dataKey: key,
					recoverySaved: file.recoverySaved,
				};
		} catch {
			// A reset or other keychain: the recovery key is the way in.
		}
	}
	return { status: "locked" };
}

/** Creates the key. The recovery key text is returned once and never stored. */
export async function createKeyring(dir: string, keychain: KeyWrap) {
	const dataKey = crypto.randomBytes(32);
	const recoveryKey = crypto.randomBytes(32);
	let wrapped: string | null = null;
	try {
		wrapped = (await keychain.wrap(dataKey)).toString("base64");
	} catch {
		wrapped = null;
	}
	write(dir, {
		version: 1,
		keychain: wrapped,
		recoveryWrap: seal(recoveryKey, dataKey, "recovery-wrap").toString(
			"base64",
		),
		keyCheck: seal(dataKey, Buffer.from(CHECK_TEXT), "key-check").toString(
			"base64",
		),
		recoverySaved: false,
	});
	return { dataKey, recoveryKeyText: formatRecoveryKey(recoveryKey) };
}

/**
 * A new recovery key for an open store (the first one was never confirmed
 * saved, and a key is shown once). The old one stops working.
 */
export function replaceRecoveryKey(dir: string, dataKey: Buffer) {
	const file = read(dir);
	if (!file) throw new Error("There is no local chat store.");
	const recoveryKey = crypto.randomBytes(32);
	write(dir, {
		...file,
		recoveryWrap: seal(recoveryKey, dataKey, "recovery-wrap").toString(
			"base64",
		),
		recoverySaved: false,
	});
	return formatRecoveryKey(recoveryKey);
}

/** Forgets a key nobody confirmed saving (the person declined to): the next launch starts over. */
export function discardKeyring(dir: string) {
	fs.rmSync(path.join(dir, KEY_FILE), { force: true });
}

/** The person confirmed they saved the recovery key. */
export function markRecoverySaved(dir: string) {
	const file = read(dir);
	if (file) write(dir, { ...file, recoverySaved: true });
}

/**
 * Opens the store with the recovery key and wraps the data key under the
 * current keychain again. Throws on a typo or a key that is not this store's.
 */
export async function unlockWithRecoveryKey(
	dir: string,
	keychain: KeyWrap,
	recoveryKeyText: string,
): Promise<Buffer> {
	const file = read(dir);
	if (!file) throw new Error("There is no local chat store to unlock.");
	const recoveryKey = parseRecoveryKey(recoveryKeyText);
	let dataKey: Buffer;
	try {
		dataKey = open(
			recoveryKey,
			Buffer.from(file.recoveryWrap, "base64"),
			"recovery-wrap",
		);
	} catch {
		throw new Error("That recovery key is not the one for this store.");
	}
	if (!verified(dataKey, file))
		throw new Error("That recovery key is not the one for this store.");
	let wrapped: string | null = null;
	try {
		wrapped = (await keychain.wrap(dataKey)).toString("base64");
	} catch {
		wrapped = null;
	}
	write(dir, { ...file, keychain: wrapped, recoverySaved: true });
	return dataKey;
}
