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
	{ readonly harnessId: string; readonly modelId: string }
>();

export function noteChatModelChoice(
	chatId: string | null | undefined,
	harnessId: string,
	modelId: string,
) {
	if (!chatId || !modelId) return;
	choices.set(chatId, { harnessId, modelId });
}

/** The chat's model in this page for that harness, or "". */
export function chatModelChoice(
	chatId: string | null | undefined,
	harnessId: string,
): string {
	if (!chatId) return "";
	const choice = choices.get(chatId);
	return choice?.harnessId === harnessId ? choice.modelId : "";
}

/** Tests only: a fresh page. */
export function forgetChatModelChoices() {
	choices.clear();
}
