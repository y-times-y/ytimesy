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
	choices.set(chatId, { harnessId, modelId, at });
}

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
