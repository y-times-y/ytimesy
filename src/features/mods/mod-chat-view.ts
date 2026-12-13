import type { SessionItem } from "#/domain/session-item";
import type { ChatView, TurnUsage } from "./mod-runtime";

const MAX_MESSAGES = 200;
const MAX_TEXT = 20_000;

function usageOf(item: SessionItem): TurnUsage | undefined {
	if (item.kind !== "userMessage" || !item.apiUsage) return undefined;
	const usage = item.apiUsage;
	return {
		inputTokens: usage.inputTokens,
		outputTokens: usage.outputTokens,
		costUsd: usage.costUsd ?? null,
	};
}

/** The open chat as a mod with "chat.read" sees it: the person's messages and the replies, newest last, bounded. */
export function modChatView(
	chatId: string | null,
	title: string,
	items: readonly SessionItem[],
): ChatView {
	const messages = items
		.flatMap((item): ChatView["messages"][number][] => {
			if (item.kind === "userMessage") {
				const usage = usageOf(item);
				return [
					{
						role: "user" as const,
						text: item.text.slice(0, MAX_TEXT),
						...(usage ? { usage } : {}),
					},
				];
			}
			if (item.kind === "agentMessage")
				return [
					{ role: "assistant" as const, text: item.text.slice(0, MAX_TEXT) },
				];
			return [];
		})
		.slice(-MAX_MESSAGES);
	return { chatId, title, messages };
}

/** The usage of the last turn in the chat (on its user message), for turn.finished. */
export function lastTurnUsage(items: readonly SessionItem[]): TurnUsage | null {
	for (let i = items.length - 1; i >= 0; i--) {
		const item = items[i];
		if (item?.kind === "userMessage") return usageOf(item) ?? null;
	}
	return null;
}
