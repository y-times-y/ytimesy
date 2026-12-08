/**
 * Turning the local store on for the paired account (main process): the flag,
 * the account's directory, and the key with its unskippable recovery key.
 * The dialogs are injected (dialogs.ts has the native ones); the flow here is
 * what the tests drive.
 */
import path from "node:path";
import {
	createKeyring,
	discardKeyring,
	type KeyWrap,
	loadKeyring,
	markRecoverySaved,
	replaceRecoveryKey,
	unlockWithRecoveryKey,
} from "./keyring.ts";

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
}): Promise<Buffer | null> {
	const { directory, keychain, dialogs } = input;
	const state = await loadKeyring(directory, keychain);
	if (state.status === "lost") {
		await dialogs.showKeyLost?.(state.reason).catch(() => undefined);
		return null;
	}
	if (state.status === "new") {
		const created = await createKeyring(directory, keychain);
		if (!(await dialogs.showNewKey(created.recoveryKeyText))) {
			discardKeyring(directory);
			return null;
		}
		markRecoverySaved(directory);
		return created.dataKey;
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
