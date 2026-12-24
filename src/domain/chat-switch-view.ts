import { isTurnRunning, type SessionTurnStatus } from "./session-item";

/** A held view read this recently needs no confirmation before it is shown as it is. */
export const HELD_VIEW_FRESH_MS = 5_000;

/**
 * What the page knows now about a chat's turn, without reading it: the hub's
 * status (pushed the moment it changed) first, then this computer's store, then
 * the sidebar list's.
 *
 * A chat the app's store holds has one truth for a running turn: the store.
 * The server's list never hears of a turn this computer runs, so it says idle
 * for it; that idle must not be laid over the held view (the chat showed done
 * for a moment, then working again). The store's running is certain; its
 * "not running" may be a few seconds old, so it is no reason to change a held
 * view (the open's own read settles that), and the list is not consulted.
 */
export function liveChatTurnStatus(input: {
	readonly hub?: SessionTurnStatus;
	readonly listed?: SessionTurnStatus;
	/** The status of the chat's entry in this computer's store; absent for a chat it does not hold. */
	readonly store?: SessionTurnStatus;
	/**
	 * The held view was read within HELD_VIEW_FRESH_MS. A store that lists the
	 * chat as ended contradicts a view read longer ago than that (the turn ended
	 * since: it showed working when opened again); a fresher view may be of a
	 * turn the store has not listed yet, so it stands.
	 */
	readonly heldFresh?: boolean;
}): SessionTurnStatus | undefined {
	// A running turn on this computer is certain; a hub status heard earlier
	// ("completed" of the turn before, until the server hears of the new one)
	// must not hide it.
	if (input.store === "running") return "running";
	if (input.hub) return input.hub;
	if (input.store !== undefined)
		return input.heldFresh === false ? "idle" : undefined;
	return input.listed;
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
 * The turn status a chat opened on screen shows at once (before its own read
 * lands): the live status laid over the held view's, or the live status alone
 * for a chat the page holds no view of. The page and the working-state
 * simulation (tests/sim) both call this.
 */
export function openedTurnStatus(
	live: Parameters<typeof liveChatTurnStatus>[0],
	held?: { readonly turnStatus: SessionTurnStatus },
): SessionTurnStatus {
	const status = liveChatTurnStatus(live);
	return held ? overlayLiveStatus(held, status).turnStatus : (status ?? "idle");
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

/**
 * What a chat opened without a held view shows once the browser's saved copy
 * of it is read: the copy's transcript, but never its word on a turn known to
 * run now. The copy was saved before that turn, so it says idle, and the chat
 * showed done until the read landed. A page that moved to another chat, or
 * already has a transcript, stays as it is.
 */
export function savedCopyShown<
	View extends {
		readonly agentSessionId?: string | null;
		readonly items: readonly unknown[];
		readonly turnStatus: SessionTurnStatus;
	},
>(shown: View, copy: View, chatId: string): View {
	if (shown.agentSessionId !== chatId || shown.items.length > 0) return shown;
	return isTurnRunning(shown.turnStatus)
		? { ...copy, turnStatus: shown.turnStatus }
		: copy;
}
