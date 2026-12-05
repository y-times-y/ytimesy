/**
 * What GitHub's error says about why a call failed, counts and flags only:
 * the HTTP status, whether it was a rate limit, and the two rate-limit
 * header numbers. Never a token, a user id or a repository name.
 */
export type GithubFailureDetail = {
	readonly status: number | null;
	readonly rateLimited: boolean;
	readonly rateLimitRemaining: number | null;
	readonly retryAfterSeconds: number | null;
};

function headerNumber(headers: unknown, name: string): number | null {
	let raw: unknown;
	if (headers instanceof Headers) raw = headers.get(name);
	else if (typeof headers === "object" && headers !== null)
		raw = (headers as Record<string, unknown>)[name];
	if (typeof raw !== "string" && typeof raw !== "number") return null;
	const value = Number(raw);
	return raw !== "" && Number.isFinite(value) ? value : null;
}

export function githubFailureDetail(cause: unknown): GithubFailureDetail {
	const status =
		typeof cause === "object" &&
		cause !== null &&
		"status" in cause &&
		typeof cause.status === "number"
			? cause.status
			: null;
	const headers =
		cause instanceof Response
			? cause.headers
			: typeof cause === "object" && cause !== null && "response" in cause
				? (cause.response as { headers?: unknown } | undefined)?.headers
				: undefined;
	const rateLimitRemaining = headerNumber(headers, "x-ratelimit-remaining");
	const retryAfterSeconds = headerNumber(headers, "retry-after");
	const rateLimited =
		status === 429 ||
		(status === 403 &&
			(rateLimitRemaining === 0 ||
				(retryAfterSeconds !== null && retryAfterSeconds >= 0)));
	return { status, rateLimited, rateLimitRemaining, retryAfterSeconds };
}

/** The seconds a git client is told to wait: GitHub's own hint, kept short. */
export function gitRetryAfterSeconds(detail: GithubFailureDetail) {
	return Math.min(30, Math.max(1, Math.ceil(detail.retryAfterSeconds ?? 5)));
}

/** One counts-only warn line for a failed GitHub call in the git proxy. */
export function logGithubFailure(
	stage: "repository-access" | "installation-token",
	tokenKind: "installation" | "user",
	detail: GithubFailureDetail,
) {
	console.warn("Git proxy GitHub call failed.", {
		stage,
		tokenKind,
		status: detail.status,
		rateLimited: detail.rateLimited,
		rateLimitRemaining: detail.rateLimitRemaining,
		retryAfterSeconds: detail.retryAfterSeconds,
	});
}
