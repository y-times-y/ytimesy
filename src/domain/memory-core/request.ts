import type { ModelMessage } from "ai";
import { isUserRequestMessage } from "../api-conversation";
import type { SessionItem } from "../session-item";

/** Index of the message that is the chat's current user request, or -1. */
export function currentRequestIndex(
	messages: readonly ModelMessage[],
	items: readonly SessionItem[],
) {
	for (let index = messages.length - 1; index >= 0; index--)
		if (isUserRequestMessage(items, messages[index])) return index;
	return -1;
}

/** The text of the user's latest message. */
export function latestUserText(items: readonly SessionItem[]) {
	for (let index = items.length - 1; index >= 0; index--) {
		const item = items[index];
		if (item.kind === "userMessage") return item.text;
	}
	return "";
}
