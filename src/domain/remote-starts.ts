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
 * A cloud Super agent has no way to start or place a chat on a computer.
 */
export const REMOTE_STARTS_REFUSAL =
	"This computer does not accept chats from your other devices. Turn on Let my other devices start chats here, in ytimesy on that computer (Settings > This computer).";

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
};

export function remoteStartAllowed(facts: RemoteStartFacts): boolean {
	if (facts.remoteStarts || facts.queuedDelivery) return true;
	if (facts.callerDeviceId === undefined) return true;
	return facts.callerDeviceId === facts.deviceId;
}

/** The tooltip on a computer other clients cannot pick. */
export const REMOTE_STARTS_OFF_TOOLTIP =
	"Off on that computer. Turn on Let my other devices start chats here in ytimesy on it.";
