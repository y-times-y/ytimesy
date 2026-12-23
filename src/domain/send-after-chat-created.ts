/**
 * A first message sent while a new chat's id is still being made. Refusing it
 * ("send that again in a moment") cost people their message: they pressed Enter,
 * saw nothing happen and waited. It waits for the chat instead, then goes through
 * the same send once the page holds the chat's id, or once making it failed: the
 * send then makes the chat. If the person went elsewhere meanwhile the message
 * comes back to the composer.
 */
export type HeldSendResult = "sent" | "unsent" | "unsentElsewhere";

export async function sendAfterChatCreated(input: {
	/** Settles true when the send can go, false when the person went elsewhere. */
	readonly creation: Promise<boolean>;
	/** The same send again, from the latest render (it then sees the chat's id). */
	readonly retry: () => Promise<HeldSendResult> | undefined;
	/** The page commits the new chat's state in this moment. */
	readonly settleMs?: number;
	readonly wait?: (ms: number) => Promise<void>;
}): Promise<HeldSendResult> {
	const created = await input.creation.catch(() => false);
	if (!created) return "unsent";
	const wait =
		input.wait ??
		((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
	await wait(input.settleMs ?? 60);
	return (await input.retry()) ?? "unsent";
}
