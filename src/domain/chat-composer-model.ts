/**
 * Which model the composer holds for the open chat. One rule, in this order:
 *
 * 1. the model this chat was last sent on or set to in this page (a send, a
 *    pick in its composer, a move to the cloud or a computer);
 * 2. else the chat's own model: what its view names for a chat that already
 *    has messages (its last turn's model, or the one recorded for it);
 * 3. else what the composer already holds (a new chat's draft);
 *
 * then checked against the models offered (composerModelIdForCatalog). The
 * first two are kept even while they are not offered (this computer's models
 * not read yet, a model no longer offered): a chat's model is never swapped
 * for the last model of another chat behind the person's back.
 */
import { composerModelIdForCatalog } from "./listed-model";
import { parseLocalRouteId } from "./local-route";

/**
 * The model a chat that has messages runs on, as its view names it, for the
 * harness the composer is on; "" when there is none to follow. A new chat has
 * none: the model a new chat's record names is the server's default, not a
 * choice. A model of this computer runs on ytimesy's own harness ("api") and
 * counts there whatever the chat's connection says (a chat on this computer
 * has no cloud connection); a cloud model counts for the harness the chat is
 * connected to.
 */
export function chatOwnModelId(input: {
	readonly listedModelId: string | null | undefined;
	readonly hasMessages: boolean;
	readonly harnessId: string;
	readonly connectedHarness: string | null;
}): string {
	const id = input.listedModelId?.trim() ?? "";
	if (!id || !input.hasMessages) return "";
	if (parseLocalRouteId(id)) return input.harnessId === "api" ? id : "";
	return input.connectedHarness === input.harnessId ? id : "";
}

export function composerModelForChat(input: {
	/** What the composer holds now. */
	readonly current: string;
	/** The model this chat was last sent on or set to in this page, for this harness. */
	readonly choice: string;
	/** The chat's own model (chatOwnModelId). */
	readonly chatModelId: string;
	readonly catalog: readonly { readonly id: string }[];
	/** The catalog read is this harness's own, not a stand-in. */
	readonly catalogSettled: boolean;
	readonly lastUsedForCatalog?: string;
	readonly excludedIds?: readonly string[];
	/** The chat ran on a computer and is in the cloud now: a computer's model, chosen or its own, is no longer one of its models. */
	readonly movedToCloud?: boolean;
}): string {
	const still = (id: string) =>
		input.movedToCloud && parseLocalRouteId(id) ? "" : id;
	const choice = still(input.choice);
	const chatModelId = still(input.chatModelId);
	const wanted = choice || chatModelId || still(input.current);
	if (wanted && !input.catalogSettled) return wanted;
	return composerModelIdForCatalog({
		requestedId: wanted,
		catalog: input.catalog,
		lastUsedForCatalog: input.lastUsedForCatalog,
		excludedIds: input.excludedIds,
		keepIds: [choice, chatModelId],
	});
}

/**
 * The model the composer falls back to when the chat gives it none (the
 * catalog's preference comes after it): the model last used in this composer
 * for the same chat, else the chat's own, else the model chosen last time (the
 * one a new chat opens on, and the desktop's default for a chat on this
 * computer). A chat opened from another never takes the model used in the
 * chat before it.
 */
export function composerFallbackModel(input: {
	readonly lastUsedHere: string;
	readonly chatModelId: string;
	readonly remembered: string;
	readonly openedFromAnotherChat: boolean;
}): string {
	return (
		(input.openedFromAnotherChat ? "" : input.lastUsedHere) ||
		input.chatModelId ||
		input.remembered
	);
}

/**
 * Whether the composer's chat id just appeared for the chat its draft became,
 * so the draft's choice (a pick, the model of the first send) is that chat's.
 * A new chat started from the sidebar is picked and sent while it has no id;
 * its id comes after. Opening another chat from a draft is not that: a chat
 * with messages that the draft did not send, or one whose read is landing.
 */
export function draftBecomesChat(input: {
	readonly previousChatId: string | null;
	readonly chatId: string | null;
	readonly hasDraftChoice: boolean;
	readonly draftSent: boolean;
	readonly chatEmpty: boolean;
	readonly opening: boolean;
}): boolean {
	if (input.previousChatId !== null || input.chatId === null) return false;
	if (!input.hasDraftChoice) return false;
	return input.draftSent || (input.chatEmpty && !input.opening);
}
