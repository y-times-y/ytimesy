import { shortAnswerCache } from "./short-answer";

/**
 * Pull request list answers shared for 5 s per user and repository: tabs and
 * focus bursts asking for the same list within that window cost one GitHub
 * pass. A write (merge, ready, comment) drops them, and GitHub reads under
 * them revalidate with ETags, so a stale list lasts at most the window.
 */
export const recentPullRequestLists = shortAnswerCache<unknown>({
	ttlMs: 5_000,
});
