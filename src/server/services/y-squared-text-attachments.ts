import type { ModelMessage } from "ai";
import {
	isTextLikeAttachment,
	Y_SQUARED_TEXT_FILE_BYTES,
	Y_SQUARED_TEXT_MESSAGE_BYTES,
	ySquaredModelMessages,
	ySquaredNoteAttachments,
	ySquaredTextBlock,
} from "#/domain/y-squared-images";
import { downloadMessageAttachment } from "../adapters/checkpoints/storage";

const MEGABYTE_LABEL = /MB$/;

function messageTexts(message: ModelMessage) {
	if (message.role !== "user") return [];
	if (typeof message.content === "string") return [message.content];
	return message.content.flatMap((part) =>
		part.type === "text" ? [part.text] : [],
	);
}

/**
 * The text of the text-like files attached in Y²'s history, as ready blocks by
 * attachment id. Y² has no machine to read them from, so it reads them inline:
 * at most 24 KB per file and 64 KB per message; binary and megabyte-sized
 * files stay a name. The content is returned to the caller and never logged.
 */
export async function ySquaredTextExpansions(
	messages: readonly ModelMessage[],
	load: (attachmentId: string) => Promise<string>,
) {
	const blocks = new Map<string, string>();
	for (const message of messages) {
		let remaining = Y_SQUARED_TEXT_MESSAGE_BYTES;
		for (const text of messageTexts(message))
			for (const file of ySquaredNoteAttachments(text)) {
				if (
					remaining <= 0 ||
					blocks.has(file.id) ||
					MEGABYTE_LABEL.test(file.size) ||
					!isTextLikeAttachment(file.name, file.kind)
				)
					continue;
				const base64 = await load(file.id).catch(() => null);
				if (base64 === null) continue;
				const bytes = Buffer.from(base64, "base64");
				const block = ySquaredTextBlock(
					file.name,
					bytes,
					Math.min(remaining, Y_SQUARED_TEXT_FILE_BYTES),
				);
				if (!block) continue;
				remaining -= block.used;
				blocks.set(file.id, block.block);
			}
	}
	return blocks;
}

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
