import { z } from "zod";

/**
 * What the web or a phone seals for a chat on a computer
 * (docs/design/local-first-chats.md 3.6): the message and its model, in the
 * shape the computer's own send takes. The message id is the transit queue's
 * (it becomes the message's id in the chat). Text only: files do not travel
 * this road.
 */
export const SEALED_MESSAGE_MAX_TEXT = 100_000;

export const sealedMessage = z
	.object({
		v: z.literal(1),
		text: z.string().min(1).max(SEALED_MESSAGE_MAX_TEXT),
		/** The chat's local route id (`local:<provider>:<model>`). */
		modelId: z.string().min(1).max(200),
		variant: z.string().min(1).max(64).optional(),
	})
	.strict();
export type SealedMessage = z.infer<typeof sealedMessage>;

/** The computer's side: the bytes it opened, as a message, or null when they are not one. */
export function parseSealedMessage(
	plaintext: Uint8Array,
): SealedMessage | null {
	try {
		const parsed = sealedMessage.safeParse(
			JSON.parse(new TextDecoder().decode(plaintext)),
		);
		return parsed.success && parsed.data.text.trim() ? parsed.data : null;
	} catch {
		return null;
	}
}
