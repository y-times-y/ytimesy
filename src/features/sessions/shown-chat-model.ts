import { useSyncExternalStore } from "react";
import type { SidebarChat } from "#/domain/sidebar-chats";

/**
 * What the open composer shows for its chat: the model selected in it and,
 * while the chat has no message, where it will run. The sidebar draws its row
 * from this, so the row and the composer never disagree: a chat with nothing
 * sent has only the server's default (Cloud), and a model just picked reaches
 * the chat's record with the next message.
 */
export type ShownChatModel = {
	readonly modelId: string;
	/** The chat has no message: the composer's picker is its only place. */
	readonly unsent: boolean;
	/**
	 * While `unsent`, where the first message will go; then the place the
	 * composer's toggle shows, once it is known (the list the row comes from can
	 * be seconds behind a new chat or a move).
	 */
	readonly place?: "cloud" | "device";
};

type ShownChatModels = ReadonlyMap<string, ShownChatModel>;

const NONE: ShownChatModels = new Map();
let shown = NONE;
const listeners = new Set<() => void>();

function replace(next: ShownChatModels) {
	shown = next;
	for (const listener of listeners) listener();
}

/**
 * The composer shows this for the chat. Returns what to do when it closes: a
 * chat with nothing sent keeps its choice in the sidebar (nothing else holds
 * it), any other chat's row goes back to the chat's own record.
 */
export function showChatModel(chatId: string, next: ShownChatModel) {
	const held = shown.get(chatId);
	if (
		held?.modelId !== next.modelId ||
		held.unsent !== next.unsent ||
		held.place !== next.place
	)
		replace(new Map(shown).set(chatId, next));
	return () => {
		if (next.unsent || !shown.has(chatId)) return;
		const rest = new Map(shown);
		rest.delete(chatId);
		replace(rest);
	};
}

export function useShownChatModels(): ShownChatModels {
	return useSyncExternalStore(
		(listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		() => shown,
		() => NONE,
	);
}

/** The sidebar's chat with what its composer shows. */
export function withShownModel(
	chat: SidebarChat,
	model: ShownChatModel | undefined,
): SidebarChat {
	if (!model?.modelId) return chat;
	if (!model.unsent)
		return {
			...chat,
			listedModelId: model.modelId,
			...(model.place ? { executionPlace: model.place } : {}),
		};
	// Its first message went from elsewhere: the chat's own record is newer.
	if (chat.title !== "New session") return chat;
	return {
		...chat,
		listedModelId: model.modelId,
		...(model.place ? { executionPlace: model.place } : {}),
	};
}
