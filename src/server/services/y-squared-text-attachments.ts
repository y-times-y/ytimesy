import type { ModelMessage } from "ai";
import { ySquaredModelMessages } from "#/domain/y-squared-images";
import { downloadMessageAttachment } from "../adapters/checkpoints/storage";
import { ySquaredTextExpansions } from "./y-squared-text-expansions";

export { ySquaredTextExpansions };

/** Y²'s model input: the attachment note, with the text files shown inline. */
export async function ySquaredPromptMessages(
	messages: readonly ModelMessage[],
	chat: { readonly userId: string; readonly sessionId: string },
) {
	const expansions = await ySquaredTextExpansions(messages, (id) =>
		downloadMessageAttachment(chat.userId, chat.sessionId, id),
	);
	return ySquaredModelMessages(messages, expansions);
}
