import type { ComputerAnswer } from "../../../../src/server/jobs/device-live-reads.ts";
import type { QueuedChange } from "../../../../src/server/jobs/device-runner.ts";
import type { LocalQueueOutcome } from "../../../../src/server/jobs/local-queue.ts";
import type { LocalSendRequest } from "../../../../src/server/jobs/local-send.ts";
import type { ComputerOptions } from "./store-chats/live-reads.ts";

/**
 * What this computer does when the web asks (a local-only user's computer as a
 * whole, docs/design/local-only-chats.md 4.3): a send is the same local send
 * as a message typed in the app's window, a new chat starts only in a folder
 * this computer allows (the web names it by the opaque id the list gave),
 * and Stop is the window's Stop. Nothing here reads a chat or the model's
 * answer: the answers are codes and a status.
 */
export function computerOptions(input: {
	readonly folders: () => readonly string[];
	/** The opaque id the list gave a folder (the store's keyed id). */
	readonly folderId: (folder: string) => string;
	/**
	 * This computer's own project of a folder (local-only mode). The web names a
	 * project it knows (or none that means anything here): the chat belongs to
	 * the folder's project on this computer, whatever the web said.
	 */
	readonly projectIdOf?: (folder: string) => string;
	/** The chat already holds this message (as an item or waiting in its queue). */
	readonly holds: (chatId: string, messageId: string) => boolean;
	readonly startLocal: (
		request: LocalSendRequest,
	) => Promise<LocalQueueOutcome>;
	readonly stopLocal: (chatId: string) => boolean;
	/** Send now, Edit and Remove on a message waiting here; false when it no longer waits. */
	readonly changeQueued?: (change: QueuedChange) => boolean;
	readonly newId?: () => string;
	/** The project a chat is the Super agent of, with its folder (null for any other chat). */
	readonly y2Project?: (
		chatId: string,
	) => { readonly projectId: string; readonly folder: string } | null;
	/** The chat has a row in this computer's store (a Super agent has none before its first message). */
	readonly exists?: (chatId: string) => boolean;
	/**
	 * Keeps a model as the chat's own here (what the app's window keeps at its
	 * own send), so the app and the next read from any device show it.
	 */
	readonly noteModel?: (chatId: string, modelId: string) => void;
}): ComputerOptions {
	const newId = input.newId ?? (() => crypto.randomUUID());
	return {
		folders: input.folders,
		async send(chatId, request) {
			// A message already in the chat (a retry of the same send) is taken once.
			if (input.holds(chatId, request.messageId))
				return { ok: true, data: { status: "accepted" } };
			// A project's Super agent that has not run yet starts in its project's own
			// folder, as its first message from the app's window does; nothing of that
			// comes from the web.
			const y2 =
				!request.newChat && input.exists?.(chatId) === false
					? (input.y2Project?.(chatId) ?? null)
					: null;
			let folder: string | undefined;
			if (request.newChat) {
				folder = input
					.folders()
					.find((path) => input.folderId(path) === request.newChat?.folderId);
				if (!folder) return { ok: false, code: "not-found" };
			}
			let outcome: LocalQueueOutcome;
			try {
				outcome = await input.startLocal({
					chatId,
					text: request.message.text,
					// The person's own composer in a browser.
					sentBy: "person",
					modelId: request.message.modelId,
					...(request.message.variant
						? { variant: request.message.variant }
						: {}),
					clientTurnId: newId(),
					messageId: request.messageId,
					...(y2 ? { newChat: y2 } : {}),
					...(request.newChat && folder
						? {
								newChat: {
									projectId:
										input.projectIdOf?.(folder) ?? request.newChat.projectId,
									folder,
								},
							}
						: {}),
				});
			} catch {
				return { ok: false, code: "computer-off" };
			}
			const taken = outcome.started || "queued" in outcome;
			// The model chosen in the browser is the chat's model from now on: the
			// app showed (and sent its next message on) the chat's old model.
			if (taken && request.message.modelId)
				input.noteModel?.(chatId, request.message.modelId);
			if (outcome.started) return { ok: true, data: { status: "accepted" } };
			if ("queued" in outcome) return { ok: true, data: { status: "queued" } };
			return { ok: false, code: declineCode(outcome.reason) };
		},
		async start() {
			// A place only reserves the chat's id: the chat exists once its first message starts.
			return { ok: true, data: { chatId: newId() } };
		},
		stop: (chatId) => input.stopLocal(chatId),
		...(input.changeQueued ? { changeQueued: input.changeQueued } : {}),
	};
}

function declineCode(
	reason: string,
): Extract<ComputerAnswer, { ok: false }>["code"] {
	if (reason === "turn-running") return "busy";
	if (reason === "off") return "computer-off";
	return "bad-request";
}
