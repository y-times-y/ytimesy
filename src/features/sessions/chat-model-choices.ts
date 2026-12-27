import { parseLocalRouteId } from "#/domain/local-route";
import { type OwnModelChange, ownModelToFollow } from "#/domain/own-model";
import type { SessionItem } from "#/domain/session-item";

/**
 * The model each chat was last sent on or set to in this page (a send, a pick
 * in its composer, a move to the cloud or a computer), by chat and harness.
 * The composer is drawn again when another chat opens, so what it held is
 * gone; this is what it holds for a chat it opens again in the same page
 * (chat-composer-model.ts). A chat on this computer also keeps its model with
 * its own copy (noteChatModel), which a new page reads.
 */
const choices = new Map<
	string,
	{ readonly harnessId: string; readonly modelId: string; readonly at: number }
>();

export function noteChatModelChoice(
	chatId: string | null | undefined,
	harnessId: string,
	modelId: string,
	at = Date.now(),
) {
	if (!chatId || !modelId) return;
	// Later than what it replaces, also when the server's clock (an agent's
	// change) is ahead of this page's.
	const before = choices.get(chatId)?.at ?? 0;
	choices.set(chatId, { harnessId, modelId, at: Math.max(at, before + 1) });
}

/**
 * The agent's own change of model the composer is on (own-model.ts), or null
 * once the person sent on, or picked, another here or on another device.
 */
export function followedModelChange(
	chatId: string | null | undefined,
	view: {
		readonly items: readonly SessionItem[];
		readonly listedModelId?: string | null;
		readonly listedModelAt?: number | null;
	},
): OwnModelChange | null {
	if (!chatId) return null;
	const change = ownModelToFollow(view.items, choices.get(chatId)?.at);
	const setSince =
		change &&
		(view.listedModelAt ?? 0) > change.at &&
		view.listedModelId !== change.modelId;
	return setSince ? null : change;
}

/** The agent's change is the chat's choice from now on; a pick made later replaces it. */
export function noteFollowedModelChange(
	chatId: string,
	change: OwnModelChange,
) {
	if ((choices.get(chatId)?.at ?? 0) >= change.at) return;
	choices.set(chatId, {
		harnessId: composerHarnessOf(change),
		modelId: change.modelId,
		at: change.at,
	});
}

/** A computer's model runs on ytimesy's own harness. */
export const composerHarnessOf = (change: OwnModelChange) =>
	parseLocalRouteId(change.modelId) ? "api" : change.harness;

/**
 * The chat's model in this page for that harness, or "". `setAt`: when the
 * computer that holds the chat last set its model (a send or a pick there or
 * on another device); a choice made in this page before then has given way.
 */
export function chatModelChoice(
	chatId: string | null | undefined,
	harnessId: string,
	setAt?: number | null,
): string {
	if (!chatId) return "";
	const choice = choices.get(chatId);
	if (choice?.harnessId !== harnessId) return "";
	return setAt && setAt > choice.at ? "" : choice.modelId;
}

/**
 * The harness of the chat's model in this page (picked or sent on), or null.
 * `since`: when the chat itself last changed harness; a choice made before
 * then has given way.
 */
export function chatChosenHarness(
	chatId: string | null | undefined,
	since = 0,
): string | null {
	const choice = chatId ? choices.get(chatId) : undefined;
	return choice && choice.at > since ? choice.harnessId : null;
}

/** Tests only: a fresh page. */
export function forgetChatModelChoices() {
	choices.clear();
}
