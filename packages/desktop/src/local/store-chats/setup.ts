/**
 * Turning the local store on for the paired account (main process): the flag,
 * the account's directory, and the key with its unskippable recovery key.
 * The dialogs are injected (dialogs.ts has the native ones); the flow here is
 * what the tests drive.
 */
import fs from "node:fs";
import path from "node:path";
import { PLAIN_KEY } from "./crypto.ts";
import {
	createKeyring,
	discardKeyring,
	type KeyWrap,
	loadKeyring,
	markRecoverySaved,
	replaceRecoveryKey,
	unlockWithRecoveryKey,
} from "./keyring.ts";

/** Present in a plain store's folder. */
const PLAIN_MARKER = "plain-store.txt";

/**
 * `YTIMESY_LOCAL_FIRST`, like `YTIMESY_LOCAL_DEVICES`: `*` for everyone, or a
 * comma-separated list of user ids. Unset or blank: off (the default), and
 * then nothing here runs and no store file is created.
 */
export function localFirstEnabled(
	list: string | undefined,
	account: string | null,
) {
	const value = (list ?? "").trim();
	if (!value || !account) return false;
	if (value === "*") return true;
	return value
		.split(",")
		.map((entry) => entry.trim())
		.includes(account);
}

/** The user id inside a device identity (`ytdi1.<b64url {u,...}>.<sig>`). Not verified here: the edge verifies identities. */
export function accountIdFromIdentity(identity: string): string | null {
	const payload = identity.split(".")[1];
	if (!payload) return null;
	try {
		const value = JSON.parse(
			Buffer.from(payload, "base64url").toString("utf8"),
		);
		return typeof value?.u === "string" && value.u ? value.u : null;
	} catch {
		return null;
	}
}

type Paired = {
	readonly deviceId: string;
	readonly identity: string;
	readonly edgeUrl: string;
};

/** The same computer of the same account at the same edge: only its identity was renewed, so its runner stays. */
export function samePairing(before: Paired | null, after: Paired | null) {
	const account = before && accountIdFromIdentity(before.identity);
	return Boolean(
		before &&
			after &&
			account &&
			before.deviceId === after.deviceId &&
			before.edgeUrl === after.edgeUrl &&
			account === accountIdFromIdentity(after.identity),
	);
}

/** `<userData>/chats/<account>`: one store per account, and a name that cannot leave `chats`. */
export function storeDirectory(userData: string, account: string) {
	return path.join(userData, "chats", account.replace(/[^A-Za-z0-9_-]/g, "_"));
}

export type RecoveryDialogs = {
	/**
	 * Shows the recovery key once. Resolves true only when the person saved it
	 * and proved they can read it back; false when they gave up.
	 */
	showNewKey(recoveryKey: string): Promise<boolean>;
	/** Asks for the recovery key (a keychain that was reset). Null: not now. `problem` names why the last try failed. */
	askRecoveryKey(problem?: string): Promise<string | null>;
	/**
	 * Chats are here but the key file is gone or damaged, so nothing can open
	 * them and no new key is made over them. Tells the person; nothing is deleted.
	 */
	showKeyLost?(reason: "missing" | "unreadable"): Promise<void>;
};

/**
 * The store's data key, or null when the store must stay off for now (the
 * person has not saved the recovery key, or cannot unlock). Chats keep working
 * without the store; nothing is half-created: a key nobody confirmed saving
 * is discarded.
 */
export async function openStoreKey(input: {
	readonly directory: string;
	readonly keychain: KeyWrap;
	readonly dialogs: RecoveryDialogs;
	/** A new store is encrypted with a recovery key. Default false: a new store is plain. */
	readonly encrypt?: boolean;
}): Promise<Buffer | null> {
	const { directory, keychain, dialogs } = input;
	// A plain store (the default for a new one): chats are kept as readable
	// text, like Claude Code's and Codex's, so there is no key, no keychain
	// prompt and no recovery key. A store that was encrypted before has its
	// keys.json and opens the way it always did.
	if (fs.existsSync(path.join(directory, PLAIN_MARKER))) return PLAIN_KEY;
	const state = await loadKeyring(directory, keychain);
	if (state.status === "lost") {
		await dialogs.showKeyLost?.(state.reason).catch(() => undefined);
		return null;
	}
	if (state.status === "new" && input.encrypt) {
		const created = await createKeyring(directory, keychain);
		if (!(await dialogs.showNewKey(created.recoveryKeyText))) {
			discardKeyring(directory);
			return null;
		}
		markRecoverySaved(directory);
		return created.dataKey;
	}
	if (state.status === "new") {
		fs.mkdirSync(directory, { recursive: true });
		fs.writeFileSync(
			path.join(directory, PLAIN_MARKER),
			"Chats in this folder are stored as plain text, not encrypted.\n",
		);
		return PLAIN_KEY;
	}
	if (state.status === "ready") {
		if (state.recoverySaved) return state.dataKey;
		// The app quit before the key was confirmed saved: a key is shown once,
		// so a new one is made for the same data.
		const again = replaceRecoveryKey(directory, state.dataKey);
		if (!(await dialogs.showNewKey(again))) return null;
		markRecoverySaved(directory);
		return state.dataKey;
	}
	// The keychain item is missing or was reset: only the recovery key opens it.
	let problem: string | undefined;
	for (;;) {
		const text = await dialogs.askRecoveryKey(problem);
		if (text === null) return null;
		try {
			return await unlockWithRecoveryKey(directory, keychain, text);
		} catch (error) {
			problem = error instanceof Error ? error.message : "That did not work.";
		}
	}
}
