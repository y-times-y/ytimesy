import { loadComposerDraft, saveComposerDraft } from "./composer-drafts";

/**
 * A message that was not sent goes back to the message box of its chat, even
 * when the person has typed something else there or opened another chat
 * meanwhile: nothing a person wrote is thrown away.
 */
export type ReturnedMessage = {
	readonly text: string;
	readonly files: readonly File[];
};

/** The box after a message came back: that message first, then what was typed since. */
export function draftWithReturned(current: string, returned: string): string {
	if (!returned.trim()) return current;
	return current.trim() ? `${returned.trimEnd()}\n\n${current}` : returned;
}

export function createReturnedMessages(storage: {
	readonly load: (chatKey: string) => string;
	readonly save: (chatKey: string, text: string) => void;
	/** Runs when the page goes away; returns the way to stop listening. */
	readonly onLeave?: (leaving: () => void) => () => void;
}) {
	const boxes = new Map<string, (message: ReturnedMessage) => void>();
	/** Files cannot be saved as a draft: kept until the chat's box shows again. */
	const files = new Map<string, readonly File[]>();
	return {
		/**
		 * A message still waiting for the connection: a page that goes away
		 * before it went leaves its text as the chat's draft. Returns the way to
		 * let go of it (sent, or back in the box).
		 */
		keepWhileWaiting(chatKey: string, text: string) {
			let before: string | null = null;
			const forget = storage.onLeave?.(() => {
				before ??= storage.load(chatKey);
				storage.save(chatKey, draftWithReturned(before, text));
			});
			return () => {
				forget?.();
				// The page came back (Back button) and the message is settled.
				if (before !== null) storage.save(chatKey, before);
				before = null;
			};
		},
		/** The chat's message box is on the page. */
		show(chatKey: string, receive: (message: ReturnedMessage) => void) {
			boxes.set(chatKey, receive);
			const kept = files.get(chatKey);
			files.delete(chatKey);
			if (kept) receive({ text: "", files: kept });
			return () => {
				if (boxes.get(chatKey) === receive) boxes.delete(chatKey);
			};
		},
		giveBack(chatKey: string, message: ReturnedMessage) {
			const receive = boxes.get(chatKey);
			if (receive) return receive(message);
			storage.save(
				chatKey,
				draftWithReturned(storage.load(chatKey), message.text),
			);
			if (message.files.length)
				files.set(chatKey, [...message.files, ...(files.get(chatKey) ?? [])]);
		},
	};
}

export const returnedMessages = createReturnedMessages({
	load: loadComposerDraft,
	save: saveComposerDraft,
	onLeave: (leaving) => {
		window.addEventListener("pagehide", leaving);
		return () => window.removeEventListener("pagehide", leaving);
	},
});
