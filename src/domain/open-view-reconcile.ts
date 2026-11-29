import {
	itemsKeepingMessageInFlight,
	itemsKeepingSends,
	type SendRecord,
	type SessionItem,
	type SessionTurnStatus,
	sessionViewShouldReplaceOpenTurn,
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
	/** The message a held send is waiting on (it moves between rows as it is released). */
	readonly awaitedHeldMessageId?: string;
	/** What this page sent that is not safely in its views yet (session-item.ts). */
	readonly sends?: readonly SendRecord[];
	readonly now?: number;
}): View | null {
	const { current } = input;
	// An older state (read before a newer one, delivered after it) is ignored.
	if (viewIsBehind(current.items, input.received.items, input.sends ?? []))
		return null;
	let next = input.received;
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
	return sessionViewShouldReplaceOpenTurn({
		currentStatus: current.turnStatus,
		nextStatus: next.turnStatus,
		currentItems: current.items,
		nextItems: next.items,
		stopRequested: input.stopRequested,
	})
		? next
		: null;
}
