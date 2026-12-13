/**
 * The desktop app always has this computer paired (docs/local-execution.md,
 * "Automatic pairing"): the signed-in page pairs it by itself on first run,
 * after an expired identity, and for a different account, and renews its
 * identity while the app runs. Only the person's own choice (Turn off, or a
 * computer they removed) keeps it unpaired.
 */
import type { DevicePairing, LocalChatsState } from "./desktop-bridge";

/** The server's refusal for a computer its owner removed (never paired again silently). */
export const COMPUTER_TURNED_OFF = "COMPUTER_TURNED_OFF";

/** The server's refusal for a computer that is simply not in the account (a reset database, another account). */
export const COMPUTER_UNKNOWN =
	"This computer is not in your account any more.";

/** What Settings says once a removed computer stays off. */
export const REMOVED_COMPUTER_NOTE =
	"This computer was removed from your account. Turn it on to use it again.";

/** Renew the identity when less than this is left of it. */
export const RENEW_BEFORE_MS = 7 * 24 * 60 * 60 * 1000;

/** Whether the computer's identity should be renewed now. */
export function shouldRenewLocalDevice(
	state: Pick<LocalChatsState, "paired" | "expiresAt"> | null,
	now: number,
) {
	return Boolean(
		state?.paired &&
			state.expiresAt !== null &&
			state.expiresAt - now < RENEW_BEFORE_MS,
	);
}

/**
 * A computer paired before the install key existed tells the server its key
 * once per run (an identity renewal carries it), so a later lost identity
 * pairs it as the same computer. Null: nothing to do.
 */
export function shouldBindComputerKey(
	local: Pick<LocalChatsState, "paired" | "deviceId" | "computerKey"> | null,
	alreadyTried: boolean,
): { readonly deviceId: string; readonly computerKey: string } | null {
	if (alreadyTried || !local?.paired || !local.deviceId || !local.computerKey)
		return null;
	return { deviceId: local.deviceId, computerKey: local.computerKey };
}

type KeptStorage = {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
};
const boundKey = (deviceId: string) => `ytimesy:computer-key-bound:${deviceId}`;

/**
 * Whether this window already bound the computer's key in this run: kept in
 * the window's session storage, so a reload of the page (or Settings opened
 * by its address) does not bind again. A bind re-pairs, which restarts the
 * runner and cuts every live request of other devices.
 */
export function computerKeyBoundThisRun(
	storage: KeptStorage,
	deviceId: string,
) {
	try {
		return storage.getItem(boundKey(deviceId)) === "1";
	} catch {
		return false;
	}
}

export function markComputerKeyBound(storage: KeptStorage, deviceId: string) {
	try {
		storage.setItem(boundKey(deviceId), "1");
	} catch {
		// Blocked storage: the next load binds once more, which is harmless.
	}
}

export type AutoPairAction =
	| { readonly kind: "none" }
	/** Renew this computer's identity (still paired, or the same computer after an unpair). */
	| {
			readonly kind: "renew";
			readonly deviceId: string;
			readonly paired: boolean;
	  }
	| { readonly kind: "pair" };

/**
 * What the page should do now. `serverEnabled` is the server's answer about
 * local chats for this account (undefined until it arrives, false when off).
 * An older app, which has no automatic pairing, only has its identity renewed.
 */
export function autoPairAction(input: {
	readonly local: LocalChatsState | null;
	readonly serverEnabled: boolean | undefined;
	readonly now: number;
}): AutoPairAction {
	const { local } = input;
	if (!local || input.serverEnabled !== true) return { kind: "none" };
	if (local.paired) {
		return local.deviceId && shouldRenewLocalDevice(local, input.now)
			? { kind: "renew", deviceId: local.deviceId, paired: true }
			: { kind: "none" };
	}
	// Not paired: only an app that pairs by itself, and not after the person's choice.
	if (local.autoPair !== true) return { kind: "none" };
	return local.lastDeviceId
		? { kind: "renew", deviceId: local.lastDeviceId, paired: false }
		: { kind: "pair" };
}

/**
 * The person's "Turn on" for a computer they turned off: it comes back as the
 * SAME computer when the server still has it (its chats and its computer Super
 * agent stay attached), and pairs a new one only when there is no earlier
 * computer, or it was removed or is unknown to the account (their own choice
 * or a reset). A failed connection throws and changes nothing, so no second
 * computer is added by a flaky one.
 */
export async function turnOnComputer(
	lastDeviceId: string | null,
	deps: Pick<AutoPairDeps, "renew" | "pairNew" | "pair">,
): Promise<"renewed" | "paired"> {
	if (lastDeviceId) {
		try {
			await deps.pair(await deps.renew(lastDeviceId));
			return "renewed";
		} catch (error) {
			const message = messageOf(error);
			if (
				!message.includes(COMPUTER_TURNED_OFF) &&
				!message.includes(COMPUTER_UNKNOWN)
			)
				throw error;
		}
	}
	await deps.pair(await deps.pairNew());
	return "paired";
}

export type AutoPairDeps = {
	readonly renew: (deviceId: string) => Promise<DevicePairing>;
	readonly pairNew: () => Promise<DevicePairing>;
	readonly pair: (pairing: DevicePairing) => Promise<unknown>;
	readonly turnOff: (reason: string) => Promise<unknown>;
};
export type AutoPairOutcome =
	| "paired"
	| "renewed"
	| "turned-off"
	| "unchanged"
	| "failed";

const messageOf = (error: unknown) =>
	error instanceof Error ? error.message : "";

/**
 * Does it. A computer the owner removed stays off (the app is told, so Settings
 * shows it and nothing retries); one the server does not know is paired anew;
 * any other failure (offline, a server error) changes nothing and is retried
 * later, so no second computer is added by a flaky connection.
 */
export async function runAutoPair(
	action: AutoPairAction,
	deps: AutoPairDeps,
): Promise<AutoPairOutcome> {
	if (action.kind === "none") return "unchanged";
	try {
		if (action.kind === "pair") {
			await deps.pair(await deps.pairNew());
			return "paired";
		}
		try {
			await deps.pair(await deps.renew(action.deviceId));
			return action.paired ? "renewed" : "paired";
		} catch (error) {
			const message = messageOf(error);
			if (message.includes(COMPUTER_TURNED_OFF)) {
				await deps.turnOff(REMOVED_COMPUTER_NOTE);
				return "turned-off";
			}
			// A paired computer the server does not know is the stale check's to unpair.
			if (!message.includes(COMPUTER_UNKNOWN) || action.paired) throw error;
			await deps.pair(await deps.pairNew());
			return "paired";
		}
	} catch {
		return "failed";
	}
}
