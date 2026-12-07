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

const BACKUP_FILE = "keys.json.bak";

function parse(file: string): KeyFile | "missing" | "unreadable" {
	let text: string;
	try {
		text = fs.readFileSync(file, "utf8");
	} catch (error) {
		return (error as NodeJS.ErrnoException)?.code === "ENOENT"
			? "missing"
			: "unreadable";
	}
	try {
		const value = JSON.parse(text);
		return value?.version === 1 ? (value as KeyFile) : "unreadable";
	} catch {
		return "unreadable";
	}
}
/** The key file, or its copy when the file itself is gone or damaged (and why neither is usable). */
function readFile(
	dir: string,
): { file: KeyFile; fromCopy: boolean } | "missing" | "unreadable" {
	const main = parse(path.join(dir, KEY_FILE));
	if (typeof main === "object") return { file: main, fromCopy: false };
	const copy = parse(path.join(dir, BACKUP_FILE));
	if (typeof copy === "object") return { file: copy, fromCopy: true };
	return main === "unreadable" || copy === "unreadable"
		? "unreadable"
		: "missing";
}
function read(dir: string): KeyFile | null {
	const found = readFile(dir);
	return typeof found === "object" ? found.file : null;
}
/** Whole file on disk before the name changes, and the directory entry after: a crash leaves the old file or the new one, never nothing. */
function writeDurably(target: string, text: string) {
	const temporary = `${target}.${process.pid}.tmp`;
	const fd = fs.openSync(temporary, "w", 0o600);
	try {
		fs.writeSync(fd, text);
		fs.fsyncSync(fd);
	} finally {
		fs.closeSync(fd);
	}
	fs.renameSync(temporary, target);
	let dirFd: number | undefined;
	try {
		dirFd = fs.openSync(path.dirname(target), "r");
		fs.fsyncSync(dirFd);
	} catch {
		// Windows cannot open a directory: the rename is as durable as it gets.
	} finally {
		if (dirFd !== undefined) fs.closeSync(dirFd);
	}
}
function write(dir: string, file: KeyFile) {
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const text = JSON.stringify(file);
	writeDurably(path.join(dir, KEY_FILE), text);
	// A second copy: a damaged or deleted keys.json is not the end of the history.
	writeDurably(path.join(dir, BACKUP_FILE), text);
}
/** Is there already history here that a new key would lock away for good? */
function hasStoreData(dir: string) {
	if (fs.existsSync(path.join(dir, "chats.db"))) return true;
	try {
		return fs
			.readdirSync(path.join(dir, "backups"))
			.some((name) => /^chats-\d{8}\.db$/.test(name));
	} catch {
		return false;
	}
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
	| { readonly status: "locked" }
	/** Chats exist here but keys.json (and its copy) is gone or damaged: a new key would lock them away, so none is made. */
	| { readonly status: "lost"; readonly reason: "missing" | "unreadable" };

export async function loadKeyring(
	dir: string,
	keychain: KeyWrap,
): Promise<KeyringState> {
	const found = readFile(dir);
	if (typeof found === "string")
		return hasStoreData(dir)
			? { status: "lost", reason: found }
			: { status: "new" };
	const { file } = found;
	// keys.json came back from its copy: put it back in place.
	if (found.fromCopy) {
		try {
			write(dir, file);
		} catch {
			// The copy still works; the next write tries again.
		}
	}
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
	fs.rmSync(path.join(dir, BACKUP_FILE), { force: true });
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
