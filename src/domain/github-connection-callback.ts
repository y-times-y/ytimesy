/** Why connecting the ytimesy GitHub App did not finish, passed back to the
 * app as `?connection=<reason>` so the user sees what to do next. */
export const githubConnectionFailureReasons = [
	"denied",
	"expired",
	"wrong-account",
	"failed",
] as const;
export type GithubConnectionFailureReason =
	(typeof githubConnectionFailureReasons)[number];

export function githubConnectionFailureReason(
	value: string | null | undefined,
): GithubConnectionFailureReason | null {
	if (!value) return null;
	return (githubConnectionFailureReasons as readonly string[]).includes(value)
		? (value as GithubConnectionFailureReason)
		: "failed";
}

export function githubConnectionFailureMessage(
	reason: GithubConnectionFailureReason,
): string {
	switch (reason) {
		case "denied":
			return "GitHub access was canceled. Connect GitHub again when you're ready.";
		case "expired":
			return "The GitHub connection took too long and expired. Connect GitHub again.";
		case "wrong-account":
			return "That GitHub account isn't the one you signed in with. Switch to that account on github.com, then connect again.";
		case "failed":
			return "GitHub could not be connected. Try again in a moment.";
	}
}

/**
 * Connecting GitHub from the phone app. GitHub answers in the phone's browser,
 * which may be signed in to nothing, or as someone else. So the callback only
 * hands GitHub's answer to the app through its scheme, and the app finishes
 * with its own session. The server takes the answer only from the account
 * that started: a link someone else made connects nothing, and another app
 * that sees the answer has no session to finish it with.
 */
export const APP_GITHUB_CALLBACK = "ytimesy://github";
/** Marks a state the phone app started. It is part of what the server hashes. */
const APP_STATE_PREFIX = "app.";

export const appGithubState = (random: string) =>
	`${APP_STATE_PREFIX}${random}`;

export function isAppGithubState(state: string | null): state is string {
	return state !== null && /^app\.[A-Za-z0-9_-]{43}$/.test(state);
}

/** Where the browser goes with GitHub's answer; null when the web app started it. */
export function appGithubHandBack(query: URLSearchParams): string | null {
	const state = query.get("state");
	if (!isAppGithubState(state)) return null;
	const code = query.get("code");
	const answer = new URLSearchParams({ state });
	if (query.get("error") || !code || code.length > 256)
		answer.set(
			"error",
			query.get("error") === "access_denied" ? "denied" : "failed",
		);
	else answer.set("code", code);
	return `${APP_GITHUB_CALLBACK}?${answer}`;
}
