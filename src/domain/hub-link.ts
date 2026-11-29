/**
 * The page's view of its live link to the user's hub, as a pure state
 * machine, so the "Reconnecting…" notice is tied to what is really going on:
 * it appears only after the link has been down a few seconds, and it goes
 * away on ANY sign that the connection works (a hub message, a reopened
 * socket, a successful request). It used to be cleared by one event only (the
 * socket delivering its first whole map), which some paths never produce
 * (a page hidden for navigation that stayed, a retry waiting five minutes, a
 * close code treated as final): the notice then stayed until a reload.
 */

/** The link must have been down this long before the page says anything. */
export const HUB_NOTICE_AFTER_MS = 5_000;
/** The backoff while the tab is visible: 1, 2, 4, 8 s, then this. */
export const BACKOFF_CAP_MS = 30_000;
/** A hidden tab retries slowly (nobody is looking; the cost is a request). */
export const HIDDEN_RETRY_MS = 5 * 60_000;

/**
 * How long to wait before the next try: 1, 2, 4, 8 … up to 30 s with a
 * quarter of jitter while the tab is visible, five minutes when hidden.
 * Focus, visibility, coming online and a successful request retry at once
 * instead (the connection does that; this is only the timer).
 */
export function reconnectDelayMs(
	attempt: number,
	visible: boolean,
	random: () => number = Math.random,
): number {
	if (!visible) return HIDDEN_RETRY_MS;
	const base = Math.min(BACKOFF_CAP_MS, 1_000 * 2 ** Math.max(0, attempt));
	return Math.round(base * (0.75 + random() * 0.5));
}

export type HubLinkEvent = {
	readonly at: number;
	readonly kind: /** The socket delivered its first whole map. */
		| "open"
		/** Any message from the hub (a change, a pong). */
		| "message"
		/** Any other sign the connection works: a successful request. */
		| "httpOk"
		| "close"
		| "error"
		/** Replaced by a newer tab's socket at the hub's limit. */
		| "capReplaced"
		/** The server does not offer the hub. */
		| "notOffered"
		| "online"
		| "offline"
		| "visible"
		| "hidden"
		/** A retry timer fired (time passes; nothing else changes). */
		| "timer"
		/** The hub reports another build than this tab runs. */
		| "deployMismatch";
};

export type HubLinkState = {
	/** The socket has delivered at least once on this page. */
	readonly everOpen: boolean;
	readonly open: boolean;
	/** When the link last went down; null while it is up (or never was). */
	readonly downSince: number | null;
	/** The last sign the connection works. */
	readonly lastSignalAt: number;
	readonly online: boolean;
	readonly visible: boolean;
	readonly buildMismatch: boolean;
};

export const INITIAL_HUB_LINK: HubLinkState = {
	everOpen: false,
	open: false,
	downSince: null,
	lastSignalAt: 0,
	online: true,
	visible: true,
	buildMismatch: false,
};

export function hubLinkReduce(
	state: HubLinkState,
	event: HubLinkEvent,
): HubLinkState {
	switch (event.kind) {
		case "open":
		case "message":
			return {
				...state,
				everOpen: true,
				open: true,
				downSince: null,
				lastSignalAt: event.at,
			};
		case "httpOk":
			return { ...state, lastSignalAt: event.at };
		case "close":
		case "error":
		case "capReplaced":
		case "notOffered":
			return {
				...state,
				open: false,
				downSince: state.downSince ?? (state.everOpen ? event.at : null),
			};
		case "online":
			return { ...state, online: true };
		case "offline":
			return { ...state, online: false };
		case "visible":
			return { ...state, visible: true };
		case "hidden":
			return { ...state, visible: false };
		case "deployMismatch":
			return { ...state, buildMismatch: true };
		case "timer":
			return state;
	}
}

export type HubNotice =
	| null
	| { readonly kind: "update" }
	| { readonly kind: "offline" }
	| { readonly kind: "reconnecting" };

/** What the page says about its live link now, if anything. */
export function hubNotice(state: HubLinkState, now: number): HubNotice {
	// A newer deploy is the calm "update available", never "Reconnecting…".
	if (state.buildMismatch) return { kind: "update" };
	if (!state.online) return { kind: "offline" };
	if (!state.everOpen || state.open || state.downSince === null) return null;
	// Any sign of life since the drop: the connection works.
	if (state.lastSignalAt > state.downSince) return null;
	if (now - state.downSince < HUB_NOTICE_AFTER_MS) return null;
	return { kind: "reconnecting" };
}
