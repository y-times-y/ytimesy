/**
 * "Let my other devices start chats here" (docs/local-execution.md, "Remote
 * starts"). A computer paired with the account runs code, so a chat queued
 * for it counts as a remote start unless it comes from that same computer.
 *
 * What counts as REMOTE (refused while the computer's setting is off): any
 * web request that does not prove it is the desktop app on that computer:
 *  - a browser, a phone, or another computer's app;
 *  - the desktop app of this computer when it carries no device identity
 *    (an older app, or signed out of the pairing).
 * A request proves it with the computer's own device identity, which only the
 * desktop app's main process holds (it adds it to the app's own requests).
 *
 * What counts as LOCAL (always allowed):
 *  - a request carrying this computer's own device identity;
 *  - the cloud's own work with no request behind it: a Super agent (Y²)
 *    placed on this computer waking, a helper or side chat of a chat on this
 *    computer, a result waking its lead. They can only continue a chat that
 *    already runs on the computer; placing a chat there is itself a request
 *    and is checked (new chat, move to this computer, Y² to this computer);
 *  - the delivery of a message the chat already held in its queue (the
 *    request that queued it was checked when it arrived).
 *  - a follow-up message into a chat that already lives on this computer
 *    (`existingChat`): the setting gates NEW chats only.
 * A cloud Super agent has no way to start or place a chat on a computer.
 */
export const REMOTE_STARTS_REFUSAL =
	"This computer does not accept new chats from your other devices. Turn on Let my other devices start chats here, in ytimesy on that computer (Settings > This computer).";

/**
 * "Let my other devices use chats here", turned off on the computer: nothing
 * of its chats is open to the person's other devices, reading and writing alike.
 */
export const CHATS_CLOSED_REFUSAL =
	"This computer does not let other devices use its chats.";

/**
 * Whether the computer is closed to whoever asks. The same callers pass as
 * below (that computer itself, the cloud's own work, a message accepted
 * earlier), but a chat that already lives there is no exception: this switch
 * is about those chats.
 */
export function chatsClosedToCaller(facts: {
	readonly deviceId: string | null | undefined;
	/** The setting; null or undefined when the computer is not theirs any more. */
	readonly remoteReads: boolean | null | undefined;
	readonly callerDeviceId: string | null | undefined;
	readonly queuedDelivery?: boolean;
}): boolean {
	return (
		facts.remoteReads === false &&
		!facts.queuedDelivery &&
		facts.callerDeviceId !== undefined &&
		facts.callerDeviceId !== facts.deviceId
	);
}

export type RemoteStartFacts = {
	/** The computer the turn is queued for. */
	readonly deviceId: string;
	/** Its "Let my other devices start chats here" setting. */
	readonly remoteStarts: boolean;
	/**
	 * The computer a verified device identity on the request names; null for a
	 * request without one; undefined when no web request is involved (the
	 * cloud's own work).
	 */
	readonly callerDeviceId: string | null | undefined;
	/** A message the chat's own queue already held. */
	readonly queuedDelivery?: boolean;
	/**
	 * The message continues a chat that already lives on this computer
	 * (`isExistingChatOnDevice`). The setting gates starting NEW chats here;
	 * the owner's other devices may still write into an existing one.
	 */
	readonly existingChat?: boolean;
};

export type ChatRowFacts = {
	/** The chat row exists and belongs to the signed-in user. */
	readonly found: boolean;
	readonly executionPlace: string | null | undefined;
	readonly chatDeviceId: string | null | undefined;
	readonly chatRole: string | null | undefined;
	readonly parentSessionId: string | null | undefined;
	/**
	 * The chat is a fork (it carries the fork-origin marker, `FORK_ORIGIN_REQUEST_ID`).
	 * A fork has no parent row, so this is what keeps it from counting as an
	 * existing chat: a fork is a new chat, and its placement is checked when
	 * it is made.
	 */
	readonly forkedHere?: boolean | null;
};

/**
 * Receipt row (agent_task_command_receipt) written in the same transaction
 * as a fork's chat row. It needs no migration and no column.
 */
export const FORK_ORIGIN_REQUEST_ID = "fork-origin";

/**
 * Strict: the row already exists, runs on THIS computer, and is a top-level
 * chat. A helper, side chat, fork or other thread (it has a parent) and a
 * Super agent (Y², role "y2") are never "existing chats" for this rule: they
 * are started by something else, which is itself checked. A send never
 * creates a chat or changes its computer or folder.
 */
export function isExistingChatOnDevice(
	row: ChatRowFacts,
	deviceId: string,
): boolean {
	return (
		row.found &&
		row.executionPlace === "device" &&
		row.chatDeviceId === deviceId &&
		!row.parentSessionId &&
		!row.forkedHere &&
		row.chatRole !== "y2"
	);
}

export function remoteStartAllowed(facts: RemoteStartFacts): boolean {
	if (facts.remoteStarts || facts.queuedDelivery || facts.existingChat)
		return true;
	if (facts.callerDeviceId === undefined) return true;
	return facts.callerDeviceId === facts.deviceId;
}

/** The tooltip on a computer other clients cannot pick. */
export const REMOTE_STARTS_OFF_TOOLTIP =
	"New chats are off on that computer. Turn on Let my other devices start chats here in ytimesy on it.";
