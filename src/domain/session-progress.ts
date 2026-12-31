import { isInternalChildTaskMessage, startsTurn } from "./child-task-activity";
import type { ConversationSnapshot } from "./conversation-delivery";
import { isLocalProjectId } from "./local-chat-reads";
import type { SessionItem, SessionTurnStatus } from "./session-item";

/** When the live progress stream last delivered this chat's turn. */
export type LiveProgressMark = {
	readonly sessionId: string;
	readonly receivedAt: number;
} | null;

export function progressIsFresh(
	mark: LiveProgressMark,
	sessionId: string | null,
	now: number,
) {
	return Boolean(
		mark && mark.sessionId === sessionId && now - mark.receivedAt < 20_000,
	);
}

export type SessionProgress = {
	readonly usage?: CodexUsage;
	readonly sessionId: string;
	/** The chat's last turns (transcript-page.ts). */
	readonly items: readonly SessionItem[];
	/** The chat holds turns before `items`. */
	readonly hasOlderItems?: boolean;
	readonly turnStatus: SessionTurnStatus;
	/** What the running turn waits on, when the server knows. */
	readonly phase?: ConversationSnapshot["progress"]["phase"];
	/** With `phase`: the chat's own machine is waking (turnPhaseOf). */
	readonly waking?: boolean;
};

/**
 * Snapshots replace text; reconnects never append a replayed delta twice.
 * A snapshot must hold every message the open chat shows (so one from before
 * a send never erases it); it may add later ones, such as the hidden message
 * that starts a wake-up turn after a helper's report or a command's exit.
 */
export function progressMatchesTurn(
	current: readonly SessionItem[],
	next: readonly SessionItem[],
) {
	// By the messages' own ids, never their words: the same words sent twice
	// ("yes") are two messages, and a hidden wake start in the snapshot shifts
	// positions. Every message the page shows must be in the snapshot.
	const received = new Set(
		next
			.filter(
				(item) =>
					item.kind === "userMessage" && !isInternalChildTaskMessage(item.text),
			)
			.map((item) => item.id),
	);
	return current.every(
		(item) => item.kind !== "userMessage" || received.has(item.id),
	);
}

/**
 * A running snapshot of the turn the user just stopped (sent before the stop
 * settled) must not bring it back. A wake-up turn after it starts with a new
 * message, so it still shows.
 */
export function progressRevivesStoppedTurn(input: {
	readonly stopRequested: boolean;
	readonly current: readonly SessionItem[];
	readonly next: readonly SessionItem[];
	readonly nextStatus: SessionTurnStatus;
}): boolean {
	if (!input.stopRequested || input.nextStatus !== "running") return false;
	const starts = (items: readonly SessionItem[]) =>
		items.filter(
			(item) =>
				startsTurn(item) && !(item.kind === "userMessage" && item.queued),
		).length;
	return starts(input.next) <= starts(input.current);
}

/**
 * How long the open chat keeps listening after its last helper or background
 * command was seen to end: the report or exit notice starts Main's wake-up
 * turn on the server within this window (a queued report can lag its task).
 */
export const WAKE_WATCH_MS = 90_000;

/**
 * Whether the open chat listens on its live progress stream: while its own
 * turn runs, while its helpers work (each report wakes Main), and for a short
 * window after the last helper or background command ended. A chat with only
 * a long background command does not hold a stream; its exit, seen by the
 * commands read, opens the window. Idle chats hold nothing.
 * Never for a project that is only a folder on a computer: the server has no
 * such project and refuses every try, for as long as the turn runs.
 */
export function progressStreamWanted(input: {
	readonly turnRunning: boolean;
	readonly helpersWorking: boolean;
	readonly watchingForWake: boolean;
	/** A done turn still opening its pull request; its link arrives on the stream. */
	readonly openingPullRequest?: boolean;
	readonly projectId: string | null | undefined;
}): boolean {
	if (isLocalProjectId(input.projectId)) return false;
	return (
		input.turnRunning ||
		input.helpersWorking ||
		input.watchingForWake ||
		Boolean(input.openingPullRequest)
	);
}

import type { CodexUsage } from "./codex-usage";

/**
 * A running chat's view is still re-read this often while its progress
 * stream is open, to reconcile. Each read is the chat's whole latest page
 * (up to ~250 KB from the database) and the stream already carries every
 * change (a missed one makes it resync by itself), so this is a safety net:
 * at 10 s it was the largest database read of a day (a running turn read
 * ~85 MB an hour). Every five minutes keeps each user within the Worker
 * request budget (about 1,000 a day each).
 */
export const LIVE_STREAM_RECONCILE_MS = 5 * 60_000;

/**
 * How often the open chat is read while the message it held for setup is on
 * its way to a turn: the server sends it once the environment is ready, and
 * an idle chat has no stream or poll that would show it.
 */
export const HELD_DELIVERY_POLL_MS = 1_500;
/** How often a chat on a computer is read live while something is happening there (see sessionReadInterval). */
export const LIVE_COMPUTER_POLL_MS = 1_500;
/**
 * How long the open chat looks for that turn. The minute's sweep sends a
 * held message whose release was lost, so this covers a couple of sweeps.
 */
export const HELD_DELIVERY_WATCH_MS = 3 * 60_000;

/**
 * How often the open chat's view is re-read: every `pollMs` while its turn
 * runs without a live progress stream (the stream is how progress arrives
 * otherwise), rarely while one is open, every HELD_DELIVERY_POLL_MS while a
 * held message is being delivered, never while idle.
 */
export function sessionReadInterval(input: {
	readonly polling: boolean;
	readonly streamOpen: boolean;
	readonly pollMs: number;
	/** The environment is ready and the chat's held message has not shown as sent yet. */
	readonly awaitingHeldDelivery?: boolean;
	/**
	 * A chat on a computer, read live from a browser, with a message waiting for
	 * the computer or a turn running there: no server stream carries its
	 * progress, so it is read this often until it is idle.
	 */
	readonly liveBusy?: boolean;
}): number | false {
	if (input.liveBusy) return LIVE_COMPUTER_POLL_MS;
	if (!input.polling)
		return input.awaitingHeldDelivery ? HELD_DELIVERY_POLL_MS : false;
	return input.streamOpen ? LIVE_STREAM_RECONCILE_MS : input.pollMs;
}

/** A send that has not answered by then is reported, never left pending. */
export const SEND_TIMEOUT_MS = 30_000;
export const SEND_TIMEOUT_MESSAGE =
	"Sending did not finish. Check your connection and retry.";

/** Rejects with `message` if `work` has not settled within `ms`. */
export function withinTimeout<T>(
	work: Promise<T>,
	ms: number,
	message: string,
): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(message)), ms);
		work.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			(error: unknown) => {
				clearTimeout(timer);
				reject(error);
			},
		);
	});
}

/**
 * Wait before reopening a progress stream the browser closed for good (its
 * reconnect was refused, e.g. while a deploy swaps the Worker): quick at
 * first, then up to 10 s, with jitter so a fleet of tabs does not return at
 * once. Polling covers the gap.
 */
export function progressReopenDelayMs(attempt: number, random = Math.random) {
	const base = Math.min(10_000, 500 * 2 ** Math.max(0, attempt));
	return Math.round(base * (0.75 + random() * 0.5));
}
