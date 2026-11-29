import { isTurnRunning, type SessionTurnStatus } from "./session-item";

/** A held view read this recently needs no confirmation before it is shown as it is. */
export const HELD_VIEW_FRESH_MS = 5_000;

/**
 * What the page knows now about a chat's turn, without reading it: the hub's
 * status (pushed the moment it changed) first, then the sidebar list's.
 */
export function liveChatTurnStatus(input: {
	readonly hub?: SessionTurnStatus;
	readonly listed?: SessionTurnStatus;
}): SessionTurnStatus | undefined {
	return input.hub ?? input.listed;
}

/**
 * A held view of a chat opened again, with the live status laid over it: its
 * transcript may be a few minutes old, but whether the chat is running (the
 * working indicator, the Stop button, the status line) must never come from
 * that old snapshot. The view itself when the status agrees or is unknown.
 */
export function overlayLiveStatus<
	View extends { readonly turnStatus: SessionTurnStatus },
>(view: View, live: SessionTurnStatus | undefined): View {
	if (live === undefined) return view;
	if (isTurnRunning(live) === isTurnRunning(view.turnStatus)) return view;
	return { ...view, turnStatus: live };
}

/**
 * Whether a held view may be trusted as it is until the open's read lands:
 * read a few seconds ago and agreeing with the live status, or not (a copy
 * restored from the browser's storage has no read time).
 */
export function heldViewConfirmation(input: {
	readonly heldAt: number;
	readonly now: number;
	readonly viewStatus: SessionTurnStatus;
	readonly live: SessionTurnStatus | undefined;
}): "current" | "unconfirmed" {
	if (input.heldAt <= 0 || input.now - input.heldAt > HELD_VIEW_FRESH_MS)
		return "unconfirmed";
	if (
		input.live !== undefined &&
		isTurnRunning(input.live) !== isTurnRunning(input.viewStatus)
	)
		return "unconfirmed";
	return "current";
}
