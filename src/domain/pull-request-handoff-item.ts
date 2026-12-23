import { SessionItemId } from "./ids";
import type {
	NoticeSessionItem,
	PullRequestHandoffState,
	SessionItem,
} from "./session-item";

/**
 * A root chat's turn is marked done as soon as its changes are committed;
 * pushing its branch and opening (or updating) its draft pull request
 * continue right after. This item says so in the chat meanwhile ("Opening
 * pull request…") and is replaced with the pull request's link, or removed
 * when nothing reached a pull request, once GitHub answers.
 */
export const PULL_REQUEST_HANDOFF_ITEM_SUFFIX = ":pull-request";

/**
 * How long an unanswered handoff is shown as still opening. The handoff
 * itself takes seconds; one older than this was cut off (a restart), and
 * the next turn pushes its commits.
 */
export const PULL_REQUEST_HANDOFF_STALE_MS = 2 * 60_000;

export const OPENING_PULL_REQUEST_TEXT = "Opening pull request…";

export function pullRequestHandoffItemId(turnId: string) {
	return SessionItemId(`${turnId}${PULL_REQUEST_HANDOFF_ITEM_SUFFIX}`);
}

export function openingPullRequestItem(
	turnId: string,
	now: number,
): NoticeSessionItem {
	return {
		kind: "notice",
		id: pullRequestHandoffItemId(turnId),
		message: OPENING_PULL_REQUEST_TEXT,
		pullRequest: { state: "opening", since: now },
	};
}

/** The handoff's answer: the pull request's link, or null when none was opened or updated. */
export function openedPullRequestItem(
	turnId: string,
	pull:
		| {
				readonly number: number;
				readonly url: string;
				readonly draft: boolean;
				readonly created: boolean;
		  }
		| undefined,
): NoticeSessionItem | null {
	if (!pull) return null;
	const name = `${pull.draft ? "draft PR" : "PR"} #${pull.number}`;
	return {
		kind: "notice",
		id: pullRequestHandoffItemId(turnId),
		message: pull.created ? `Opened ${name}` : `Pushed to ${name}`,
		pullRequest: {
			state: "opened",
			number: pull.number,
			url: pull.url,
			draft: pull.draft,
			created: pull.created,
		},
	};
}

/**
 * What a finished handoff leaves in the chat: the pull request, why changes
 * were not pushed, or both (one of a project's repositories was refused).
 */
export function settledHandoffItem(
	turnId: string,
	pull: Parameters<typeof openedPullRequestItem>[1],
	failure: string | undefined,
): NoticeSessionItem | null {
	const opened = openedPullRequestItem(turnId, pull);
	if (!failure) return opened;
	return opened
		? { ...opened, message: `${opened.message}. ${failure}` }
		: {
				kind: "notice",
				id: pullRequestHandoffItemId(turnId),
				message: failure,
			};
}

/**
 * The newest turn's handoff as the chat shows it: still opening (not while
 * a turn runs, nor once stale), or the pull request it reached. Null when
 * the newest turn has none.
 */
export function latestPullRequestHandoff(
	items: readonly SessionItem[],
	turnRunning: boolean,
	now: number,
): PullRequestHandoffState | null {
	for (let index = items.length - 1; index >= 0; index--) {
		const item = items[index];
		if (item.kind === "userMessage") return null;
		if (item.kind !== "notice" || !item.pullRequest) continue;
		return visiblePullRequestHandoff(item.pullRequest, turnRunning, now);
	}
	return null;
}

/** An opening handoff shown as such: not while a turn runs, nor once stale. */
export function visiblePullRequestHandoff(
	state: PullRequestHandoffState,
	turnRunning: boolean,
	now: number,
): PullRequestHandoffState | null {
	if (state.state === "opened") return state;
	if (turnRunning || now - state.since > PULL_REQUEST_HANDOFF_STALE_MS)
		return null;
	return state;
}

/**
 * One line telling the agent which pull request the platform opened for this
 * chat, from the newest handoff in the transcript (the model's history carries
 * no notices), so its answer quotes the same link as the chip. Null before any.
 */
export function pullRequestNote(items: readonly SessionItem[]): string | null {
	for (let index = items.length - 1; index >= 0; index--) {
		const item = items[index];
		if (item.kind !== "notice" || item.pullRequest?.state !== "opened")
			continue;
		const { number, url, draft } = item.pullRequest;
		return `ytimesy opened ${draft ? "draft " : ""}PR #${number} for this chat's branch (${url}); each push updates it.`;
	}
	return null;
}
