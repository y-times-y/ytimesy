import { isInternalChildTaskMessage } from "./child-task-activity";
import {
	itemsKeepingMessageInFlight,
	itemsKeepingSends,
	type SendRecord,
	type SessionItem,
	type SessionTurnStatus,
	sendsStillHeld,
	sendUnanswered,
	sessionViewShouldReplaceOpenTurn,
	turnSettledAfterUser,
	viewIsBehind,
} from "./session-item";
import { progressRevivesStoppedTurn } from "./session-progress";
import { withEarlierPages } from "./transcript-page";

/** What the open chat shows, as far as reconciling a server view needs. */
export type OpenChatView = {
	readonly agentSessionId?: string | null;
	readonly items: readonly SessionItem[];
	readonly hasOlderItems?: boolean;
	readonly turnStatus: SessionTurnStatus;
};

/**
 * The open chat's view after a server view arrives: the view to show, or
 * `null` to keep what is shown. Every read, send answer and stream snapshot
 * of the open chat goes through here, so one rule holds for all of them: what
 * the person sent stays shown until a view holds it.
 */
export function reconcileOpenView<View extends OpenChatView>(input: {
	readonly current: View;
	readonly received: View;
	/** The live stream delivered a snapshot a moment ago: it is the truth for a running turn. */
	readonly progressFresh: boolean;
	readonly stopRequested: boolean;
	/** This computer's own store says the chat's turn runs (computer-turns.ts): only it, or a Stop, ends the turn. */
	readonly computerTurnRuns?: boolean;
	/** The message a held send is waiting on (it moves between rows as it is released). */
	readonly awaitedHeldMessageId?: string;
	/** What this page sent that is not safely in its views yet (session-item.ts). */
	readonly sends?: readonly SendRecord[];
	/** Waiting messages the person removed on this page: a view read before the Remove still lists them. */
	readonly removed?: ReadonlySet<string>;
	/** Waiting messages the person pressed Send on, on this page: a view read before the press still offers it. */
	readonly released?: ReadonlySet<string>;
	readonly now?: number;
}): View | null {
	const { current } = input;
	if (input.removed?.size)
		input = {
			...input,
			received: withoutRemoved(input.received, input.removed),
		};
	if (input.released?.size)
		input = {
			...input,
			received: withReleased(input.received, input.released),
		};
	// The server names no chat for one it has no record of (a computer's chat):
	// it says nothing about the open chat's messages. Taken as it was, the chat
	// became a new one, and what was typed then went with it when it came back.
	if (
		!input.received.agentSessionId &&
		current.agentSessionId &&
		current.items.length > 0
	)
		return null;
	// An older state (read before a newer one, delivered after it) is ignored.
	if (viewIsBehind(current.items, input.received.items, input.sends ?? []))
		return withComputerQueue(current, input.received.items);
	if (
		(input.received.agentSessionId ?? current.agentSessionId) ===
			current.agentSessionId &&
		computerTurnStands({
			computerTurnRuns: input.computerTurnRuns,
			shown: current.turnStatus,
			said: input.received.turnStatus,
			stopRequested: input.stopRequested,
		})
	)
		return withComputerQueue(current, input.received.items);
	let next = input.received;
	// For a chat with no messages yet (a new chat in a project of this
	// computer) such a view's connection and models count, but the chat stays open. Without its id the composer started over, and the folder,
	// model and text chosen in it were lost.
	if (
		!next.agentSessionId &&
		current.agentSessionId &&
		current.items.length === 0
	)
		next = { ...next, agentSessionId: current.agentSessionId };
	if (next.turnStatus === "running" && input.progressFresh)
		next = {
			...next,
			items: current.items,
			hasOlderItems: current.hasOlderItems,
		};
	// The server sends the chat's last turns; older ones read stay above.
	next = withEarlierPages(current, next);
	// A view from before the stop settled must not bring the stopped turn back.
	if (
		progressRevivesStoppedTurn({
			stopRequested: input.stopRequested,
			current: current.items,
			next: next.items,
			nextStatus: next.turnStatus,
		})
	)
		return null;
	const sameChat =
		Boolean(next.agentSessionId) &&
		current.agentSessionId === next.agentSessionId;
	if (input.awaitedHeldMessageId && sameChat)
		next = {
			...next,
			items: [
				...itemsKeepingMessageInFlight(
					current.items,
					next.items,
					input.awaitedHeldMessageId,
				),
			],
		};
	// Whether the view may end the running turn is judged by what it holds itself:
	// a message put back below does not make an older view know of that message.
	const held = next.items;
	// What the person just sent stays shown until a view holds it.
	if (sameChat) {
		const kept = itemsKeepingSends(
			current.items,
			next.items,
			input.sends ?? [],
			input.now,
		);
		if (kept !== next.items) next = { ...next, items: [...kept] };
	}
	// A view that lacks a send still unanswered is from before it: it is shown,
	// but it does not end that send's turn. (Judged by what the view itself
	// holds, not by the send kept in it above; a completed or failed one is
	// refused below.)
	if (
		sameChat &&
		current.turnStatus === "running" &&
		next.turnStatus === "idle" &&
		!input.stopRequested &&
		sendUnanswered(
			current.items,
			input.received.items,
			input.sends ?? [],
			input.now,
		)
	)
		next = { ...next, turnStatus: current.turnStatus };
	return sessionViewShouldReplaceOpenTurn({
		currentStatus: current.turnStatus,
		nextStatus: next.turnStatus,
		currentItems: withoutGoneWaiting(
			current.items,
			held,
			input.sends ?? [],
			input.now,
		),
		nextItems: held,
		stopRequested: input.stopRequested,
	})
		? next
		: null;
}

/** The view without the waiting copy of a removed message. One a turn took first is no longer waiting: it stays. */
function withoutRemoved<View extends OpenChatView>(
	view: View,
	removed: ReadonlySet<string>,
): View {
	const gone = (item: SessionItem) =>
		item.kind === "userMessage" && item.queued === true && removed.has(item.id);
	return view.items.some(gone)
		? { ...view, items: view.items.filter((item) => !gone(item)) }
		: view;
}

/** The view with a pressed message still going out: its Send never comes back for a second press. */
function withReleased<View extends OpenChatView>(
	view: View,
	released: ReadonlySet<string>,
): View {
	const stale = (item: SessionItem) =>
		item.kind === "userMessage" &&
		item.queued === true &&
		!item.released &&
		released.has(item.id);
	return view.items.some(stale)
		? {
				...view,
				items: view.items.map((item) =>
					stale(item) ? { ...item, released: true as const } : item,
				) as SessionItem[],
			}
		: view;
}

/**
 * The items shown, without waiting messages the view no longer has and no send
 * of this page still protects: they were removed elsewhere. Counted as "the
 * message just sent", such a one refused every view that ended the turn, and
 * the chat stood still until a reload.
 */
function withoutGoneWaiting(
	shown: readonly SessionItem[],
	held: readonly SessionItem[],
	sends: readonly SendRecord[],
	now?: number,
): readonly SessionItem[] {
	const has = new Set(held.map((item) => item.id));
	const mine = new Set(
		sendsStillHeld(sends, now ?? Date.now()).map((send) => send.id),
	);
	return shown.filter(
		(item) =>
			item.kind !== "userMessage" ||
			!item.queued ||
			has.has(item.id) ||
			mine.has(item.id),
	);
}

/**
 * The rule of computer-turns.ts, for any word about a turn: a running turn this
 * computer's store still runs stands, whatever ends it elsewhere. (An end the
 * store itself said has already changed its word, so it never comes here.)
 */
export function computerTurnStands(input: {
	readonly computerTurnRuns: boolean | undefined;
	readonly shown: SessionTurnStatus;
	readonly said: SessionTurnStatus;
	readonly stopRequested: boolean;
}): boolean {
	return (
		input.computerTurnRuns === true &&
		input.shown === "running" &&
		input.said !== "running" &&
		!input.stopRequested
	);
}

/** How long a chat waits for the turn of a message sent behind a finished answer. */
export const NEXT_MESSAGE_STARTS_MS = 15_000;

/**
 * Whether an answer that just finished has the person's next message behind
 * it, whose turn starts in a moment: the chat keeps working (its working line,
 * Stop, its live connection) instead of looking idle until that turn is heard
 * of. Only a message known to have waited or just been sent counts, so a turn
 * that ends without words still ends.
 */
export function nextMessageStarts(input: {
	readonly shown: SessionTurnStatus;
	readonly said: SessionTurnStatus;
	readonly current: readonly SessionItem[];
	readonly next: readonly SessionItem[];
	readonly sends: readonly SendRecord[];
	readonly stopRequested: boolean;
	readonly now?: number;
}): boolean {
	if (
		input.shown !== "running" ||
		input.said !== "completed" ||
		input.stopRequested
	)
		return false;
	const last = input.next
		.filter(
			(item) =>
				item.kind === "userMessage" && !isInternalChildTaskMessage(item.text),
		)
		.at(-1);
	if (last?.kind !== "userMessage" || last.heldForSetup) return false;
	const waited =
		last.queued ||
		input.current.some(
			(item) =>
				item.kind === "userMessage" && item.id === last.id && item.queued,
		) ||
		sendsStillHeld(input.sends, input.now ?? Date.now()).some(
			(send) => send.id === last.id,
		);
	return Boolean(waited) && !turnSettledAfterUser(input.next, last.id);
}

/**
 * What an ignored view still says: that the computer's queue has a message the
 * page shows as on its way to it (session-item.ts, markedQueuedSend). The
 * page is often a running tool ahead of the store, for as long as the tool runs,
 * and the message had no Send, Edit or Remove until then. Null: nothing to take.
 */
function withComputerQueue<View extends OpenChatView>(
	current: View,
	received: readonly SessionItem[],
): View | null {
	const held = new Map(
		received.flatMap((item) =>
			item.kind === "userMessage" && item.queued && item.changeable
				? [[item.id, item] as const]
				: [],
		),
	);
	let taken = false;
	const items = current.items.map((item) => {
		const mine =
			item.kind === "userMessage" && item.queued && item.changeable === false
				? held.get(item.id)
				: undefined;
		if (mine) taken = true;
		return mine ?? item;
	});
	return taken ? { ...current, items } : null;
}

/**
 * Whether this computer's own store says the open chat's running turn is over
 * (its runner crashed and restarted, and no event told the page). Only a store
 * that holds the message the turn answers can say so: one that was not handed
 * the message yet has nothing running, and that is not the turn's end.
 */
export function computerSaysTurnEnded(input: {
	readonly current: OpenChatView;
	readonly store: Pick<OpenChatView, "items" | "turnStatus">;
	readonly sends: readonly SendRecord[];
	readonly now?: number;
}): boolean {
	const { current, store } = input;
	if (current.turnStatus !== "running" || store.turnStatus === "running")
		return false;
	if (sendUnanswered(current.items, store.items, input.sends, input.now))
		return false;
	const asked = current.items
		.filter((item) => item.kind === "userMessage" && !item.queued)
		.at(-1);
	return !asked || store.items.some((item) => item.id === asked.id);
}
