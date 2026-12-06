/**
 * Whether the local chat store is in use, decided in the main process only.
 *
 * An installed app has no environment variable to turn the store on, so it
 * asks the server (with its device identity, never a claim from the page)
 * whether its user is on the rollout (YTIMESY_LOCAL_FIRST on the Workers).
 * Both sides must agree: the store opens only for a user the server says is
 * on it (or a development run that forces it), and new chats start locally
 * only while that holds. Existing local content stays readable once the store
 * is open, even if the server later turns the user off.
 */
import fs from "node:fs";
import path from "node:path";
import { TURN_BOX_PATHS } from "../../../../../src/domain/turn-box-protocol.ts";
import { localFirstEnabled } from "./setup.ts";

export type RolloutInput = {
	/** YTIMESY_LOCAL_FIRST of this process (development): forces the store on. */
	readonly env: string | undefined;
	readonly account: string | null;
	/** What the server last said; null: not asked yet, or unreachable. */
	readonly server: boolean | null;
	/** This account already has a store on disk (it was on the rollout before). */
	readonly onDisk: boolean;
	/** The store's key is open (recovery key saved). */
	readonly storeOpen: boolean;
};

export type Rollout = {
	/** Start the key and recovery flow for this account. */
	readonly openStore: boolean;
	/** The store is open and may be read: the page's `chats` bridge answers. */
	readonly active: boolean;
	/** New chats may start on this computer (the server agrees, or dev forces it). */
	readonly newChats: boolean;
};

export function decideRollout(input: RolloutInput): Rollout {
	const none = { openStore: false, active: false, newChats: false } as const;
	if (!input.account) return none;
	const forced = localFirstEnabled(input.env, input.account);
	const wanted = forced || input.server === true;
	const openStore = wanted || input.onDisk;
	const active = openStore && input.storeOpen;
	return { openStore, active, newChats: active && wanted };
}

/** The account's store has been set up here before (its key file exists). */
export function storeOnDisk(directory: string) {
	try {
		return fs.existsSync(path.join(directory, "keys.json"));
	} catch {
		return false;
	}
}

/**
 * Asks the server whether the device's user is on the rollout. Only the device
 * identity is sent. Null on any failure (offline, refused, odd answer).
 */
export async function askServerRollout(input: {
	readonly edgeUrl: string;
	readonly identity: string;
	readonly fetch?: typeof fetch;
}): Promise<boolean | null> {
	try {
		const response = await (input.fetch ?? fetch)(
			new URL(TURN_BOX_PATHS.deviceLocalFirst, input.edgeUrl).href,
			{
				method: "POST",
				headers: {
					authorization: `Bearer ${input.identity}`,
					"content-type": "application/json",
				},
				body: "{}",
				signal: AbortSignal.timeout(15_000),
			},
		);
		if (!response.ok) {
			await response.body?.cancel().catch(() => undefined);
			return null;
		}
		const body = (await response.json().catch(() => null)) as {
			localFirst?: unknown;
		} | null;
		return typeof body?.localFirst === "boolean" ? body.localFirst : null;
	} catch {
		return null;
	}
}
