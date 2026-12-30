import type { PublicationAuthor } from "#/domain/publication";
import { githubCommitIdentityForToken } from "../adapters/github/commit-identity";
import { requestMemo } from "../adapters/request-memo";
import { githubAccessToken } from "../auth/github-connection";

/** Every message needs it, and a name changes rarely. */
const REMEMBERED_MS = 5 * 60_000;
const REMEMBERED_USERS = 500;
const remembered = new Map<
	string,
	{ at: number; author: PublicationAuthor | null }
>();

/**
 * The signed-in user's own GitHub identity, taken from their connected
 * account (never guessed), so their commits count as their contributions.
 * Null when GitHub did not identify them or could not be reached: commits
 * then keep the bot as author instead of failing the user's action.
 */
export async function managedGitAuthorForUser(
	userId: string | undefined,
): Promise<PublicationAuthor | null> {
	if (!userId) return null;
	const known = remembered.get(userId);
	if (known && Date.now() - known.at < REMEMBERED_MS) return known.author;
	return requestMemo(`managed-git-author:${userId}`, async () => {
		try {
			const author = await githubAccessToken(userId).then(
				githubCommitIdentityForToken,
			);
			remember(userId, author);
			return author;
		} catch (error) {
			// GitHub said no: the same answer comes next time. Anything else (no
			// connection, a timeout) is asked again.
			if ((error as { status?: unknown } | null)?.status === 403)
				remember(userId, null);
			return null;
		}
	});
}

function remember(userId: string, author: PublicationAuthor | null) {
	if (remembered.size >= REMEMBERED_USERS) remembered.clear();
	remembered.set(userId, { at: Date.now(), author });
}
