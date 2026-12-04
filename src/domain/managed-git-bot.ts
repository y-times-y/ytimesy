import { commitCoAuthorTrailer, type PublicationAuthor } from "./publication";

/**
 * The managed-git attribution rule shared by cloud commits (server adapters)
 * and commits made on the user's own computer (desktop jobs): the author is
 * the user's own identity, the committer is the bot, and the bot is always
 * credited with a Co-authored-by trailer.
 */

// Verified against c5620054 in the product repository's history.
export const MANAGED_GIT_BOT = {
	name: "ytimesy-agent[bot]",
	email: "328807657+ytimesy-agent[bot]@users.noreply.github.com",
} as const;

export const MANAGED_GIT_TRAILER = commitCoAuthorTrailer(MANAGED_GIT_BOT);

/** A name and an email fit for a commit's identity (no line breaks or angle brackets). */
function identityPart(value: unknown, max: number) {
	if (typeof value !== "string") return null;
	const text = value.trim();
	if (!text || text.length > max || /[<>\r\n\0]/.test(text)) return null;
	return text;
}

/**
 * An identity delivered from elsewhere (the server's answer, a git config
 * value): only name and email are kept, anything else is dropped, and an
 * unusable one is null.
 */
export function parseCommitAuthor(value: unknown): PublicationAuthor | null {
	if (!value || typeof value !== "object") return null;
	const name = identityPart((value as { name?: unknown }).name, 100);
	const email = identityPart((value as { email?: unknown }).email, 254);
	return name && email ? { name, email } : null;
}

/**
 * Who a commit on the user's computer is by: the connected GitHub identity
 * (so the contribution counts), else the identity of the computer's own git,
 * else the bot. The committer is always the bot.
 */
export function localCommitIdentity(input: {
	readonly connected?: PublicationAuthor | null;
	readonly configured?: PublicationAuthor | null;
}): { author: PublicationAuthor; committer: PublicationAuthor } {
	return {
		author: input.connected ?? input.configured ?? MANAGED_GIT_BOT,
		committer: MANAGED_GIT_BOT,
	};
}

/** The message with the bot's Co-authored-by trailer, once (as a later paragraph). */
export function withManagedTrailer(message: string) {
	if (message.split("\n").some((line) => line.trim() === MANAGED_GIT_TRAILER))
		return message;
	return `${message.trimEnd()}\n\n${MANAGED_GIT_TRAILER}`;
}
