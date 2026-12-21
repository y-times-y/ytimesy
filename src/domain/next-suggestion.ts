/**
 * The next message a finished turn suggests, shown as grey text in the empty
 * composer. Made only for a turn that asked for it (`settings.suggest`), kept
 * beside the turn's own message and never part of the model's history.
 */
import { agentPlanState } from "./agent-plan";
import { isInternalChildTaskMessage } from "./child-task-activity";
import type { SessionItem, SessionTurnStatus } from "./session-item";
import { chatWaitingOn } from "./sidebar-chats";

export const NEXT_SUGGESTION_PROMPT =
	"Suggestion request, not part of the task. Reply with only the message the user is most likely to send next, written as the user would write it, in under 20 words. Do not call any tool. If there is no clear next message, reply with NONE.";

/** Set by the web app (Settings › Suggestions); a send without it asks for none. */
export const NEXT_SUGGESTION_COOKIE = "ytimesy-suggest";

const MAX_WORDS = 20;
const MAX_CHARS = 160;

export type NextSuggestion = {
	/** The chat it was made in: a copy of the message elsewhere shows nothing. */
	readonly chatId: string;
	readonly text: string;
};

/** One delivered beside the items, for a turn run on this computer. */
export type LocalNextSuggestion = NextSuggestion & {
	readonly messageId: string;
};

/** The model's reply as a suggestion, or null when it is not one. */
export function cleanNextSuggestion(reply: string): string | null {
	const text = reply
		.trim()
		.replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, "")
		.trim();
	if (!text || text.length > MAX_CHARS || /[\n\r<]/.test(text)) return null;
	if (!/[\p{L}\p{N}]/u.test(text)) return null;
	if (/^(none|nothing|n\/a)\b[\s.!]*$/i.test(text)) return null;
	if (text.split(/\s+/).length > MAX_WORDS) return null;
	return text;
}

/** The last message a person or an agent started work with (not one still waiting). */
function lastRequest(items: readonly SessionItem[]) {
	for (let index = items.length - 1; index >= 0; index--) {
		const item = items[index];
		if (item?.kind === "userMessage" && !item.queued) return { item, index };
	}
	return null;
}

/** Nothing waits on the person, nothing is queued, and the turn did not fail. */
function settledCleanly(items: readonly SessionItem[], from: number) {
	if (items.some((item) => item.kind === "userMessage" && item.queued))
		return false;
	if (items.slice(from + 1).some((item) => item.kind === "error")) return false;
	if (chatWaitingOn(items, "completed")) return false;
	return agentPlanState(items).kind === "none";
}

/** Whether a turn that just finished gets a suggestion request. */
export function nextSuggestionAllowed(input: {
	readonly wanted: boolean;
	/** A subagent or helper thread. */
	readonly helper: boolean;
	readonly items: readonly SessionItem[];
}) {
	if (!input.wanted || input.helper) return false;
	const request = lastRequest(input.items);
	if (!request || isInternalChildTaskMessage(request.item.text)) return false;
	return settledCleanly(input.items, request.index);
}

/** The grey text the composer shows now, or null. */
export function shownNextSuggestion(input: {
	readonly chatId: string | null | undefined;
	readonly turnStatus: SessionTurnStatus;
	readonly items: readonly SessionItem[];
	readonly draft: string;
	readonly attachments: number;
	readonly local?: LocalNextSuggestion | null;
}): string | null {
	if (!input.chatId || input.draft || input.attachments) return null;
	if (input.turnStatus === "running" || input.turnStatus === "failed")
		return null;
	const request = lastRequest(input.items);
	if (!request || !settledCleanly(input.items, request.index)) return null;
	// A wake that followed is a newer turn: the suggestion was for the one before.
	if (
		input.items
			.slice(request.index + 1)
			.some((item) => item.kind === "notice" && item.wake)
	)
		return null;
	const local =
		input.local?.messageId === request.item.id ? input.local : undefined;
	const suggestion = local ?? request.item.nextSuggestion;
	return suggestion && suggestion.chatId === input.chatId
		? suggestion.text
		: null;
}

export function nextSuggestionsCookieOn(cookie: string | null | undefined) {
	return new RegExp(`(?:^|;\\s*)${NEXT_SUGGESTION_COOKIE}=1(?:;|$)`).test(
		cookie ?? "",
	);
}
