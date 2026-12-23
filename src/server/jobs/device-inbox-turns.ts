import { parseSealedMessage } from "../../domain/sealed-message";
import type { LocalQueueOutcome } from "./local-queue";
import type { LocalSendRequest } from "./local-send";

/**
 * Turns the sealed messages the computer stored (another of the person's
 * devices sent them: docs/design/local-first-chats.md 3.6) into started
 * turns. A message takes the same road as a send from the app's own window:
 * `submit` is the runner's `startLocal` (the chat's queue, then the local
 * start), so a message behind a running turn waits in the chat's sealed
 * queue, in order, and a started turn registers with the server like any
 * other.
 *
 * A message leaves the inbox only once it is a started turn, kept in the
 * chat's queue, or can never start. A crash in between leaves it in the
 * inbox, and `holds` (the message is already an item or a queued message of
 * its chat) keeps a second drain from starting it twice. Order is the order
 * of arrival; a message the runner cannot take yet (`off`) stops the drain,
 * so a later one never overtakes it.
 */
export type InboxTurnsDeps = {
	/** The stored messages, oldest first. */
	readonly list: () => readonly {
		readonly chatId: string;
		readonly messageId: string;
		readonly plaintext: Uint8Array;
	}[];
	readonly remove: (messageId: string) => void;
	/** The chat already holds this message (as an item, or waiting in its queue). */
	readonly holds: (chatId: string, messageId: string) => boolean;
	readonly submit: (request: LocalSendRequest) => Promise<LocalQueueOutcome>;
	/** A message that can never start: a name for why, never the content. */
	readonly refused: (info: { chatId: string; reason: string }) => void;
	readonly newId?: () => string;
};

export function createInboxTurns(deps: InboxTurnsDeps) {
	const newId = deps.newId ?? (() => crypto.randomUUID());
	let draining: Promise<void> | null = null;
	let again = false;
	async function run() {
		for (const stored of deps.list()) {
			const message = parseSealedMessage(stored.plaintext);
			if (!message) {
				deps.remove(stored.messageId);
				deps.refused({ chatId: stored.chatId, reason: "not-a-message" });
				continue;
			}
			if (deps.holds(stored.chatId, stored.messageId)) {
				deps.remove(stored.messageId);
				continue;
			}
			let outcome: LocalQueueOutcome;
			try {
				outcome = await deps.submit({
					chatId: stored.chatId,
					text: message.text,
					// Sealed by the person's own composer on another device.
					sentBy: "person",
					modelId: message.modelId,
					...(message.variant ? { variant: message.variant } : {}),
					clientTurnId: newId(),
					messageId: stored.messageId,
				});
			} catch {
				outcome = { started: false, reason: "off" };
			}
			if (outcome.started || "queued" in outcome) {
				deps.remove(stored.messageId);
				continue;
			}
			// The runner is not ready: this one and everything after it wait.
			if (outcome.reason === "off") return;
			deps.remove(stored.messageId);
			deps.refused({ chatId: stored.chatId, reason: outcome.reason });
		}
	}
	return {
		/** Starts what waits. Calls overlap safely: a call during a drain makes it look once more. */
		drain(): Promise<void> {
			if (draining) {
				again = true;
				return draining;
			}
			draining = (async () => {
				do {
					again = false;
					await run();
				} while (again);
			})().finally(() => {
				draining = null;
			});
			return draining;
		},
	};
}
