import { isInternalChildTaskMessage } from "./child-task-activity";
import { visibleRuntimeUserText } from "./runtime-handoff";
import {
	isQueuedUserMessage,
	isWorkspacePreamble,
	type SessionItem,
} from "./session-item";

/** A message the timeline shows as the person's: it starts a turn and closes any question card before it. */
function startsShownTurn(item: SessionItem): boolean {
	if (item.kind !== "userMessage" || isQueuedUserMessage(item)) return false;
	const text = visibleRuntimeUserText(item.text);
	return !isWorkspacePreamble(text) && !isInternalChildTaskMessage(text);
}

/**
 * Where the transcript splits into turns that are settled and the rest: the
 * index of the last message of the person's that the timeline derives the
 * same way whatever came before it (0 when there is none). The timeline's
 * rows for `items.slice(0, index)` (as a finished transcript) followed by
 * those for `items.slice(index)` are its rows for `items`, so a live update,
 * which changes only the last turn, derives only that turn again.
 *
 * Each step of the derivation starts afresh at such a message, except an
 * open question card: the person's reply to it is drawn in the card, not as
 * a message. A message answering a card is no split.
 */
export function settledTurnsEnd(items: readonly SessionItem[]): number {
	let candidate = -1;
	for (let index = items.length - 1; index >= 0; index--) {
		const item = items[index] as SessionItem;
		if (startsShownTurn(item)) {
			// The turn before `candidate` (back to this message) asked no question.
			if (candidate > 0) return candidate;
			candidate = index;
		} else if (item.kind === "userQuestion") candidate = -1;
	}
	// The earliest of the person's messages: a split only if no question came before it.
	return candidate > 0 ? candidate : 0;
}
