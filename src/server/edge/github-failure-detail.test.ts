import { afterEach, expect, it, vi } from "vitest";
import {
	githubFailureDetail,
	gitRetryAfterSeconds,
	logGithubFailure,
} from "./github-failure-detail";

const failure = (status: number, headers: Record<string, string>) =>
	Object.assign(new Error("secret ghs_abc repo acme/private"), {
		status,
		response: { headers },
	});

afterEach(() => vi.restoreAllMocks());

it("reads a primary rate limit (403 with none left)", () => {
	const detail = githubFailureDetail(
		failure(403, { "x-ratelimit-remaining": "0" }),
	);
	expect(detail).toMatchObject({ status: 403, rateLimited: true });
	expect(detail.rateLimitRemaining).toBe(0);
});

it("reads a secondary rate limit (retry-after) and a 429", () => {
	const secondary = githubFailureDetail(failure(403, { "retry-after": "12" }));
	expect(secondary).toMatchObject({ rateLimited: true, retryAfterSeconds: 12 });
	expect(gitRetryAfterSeconds(secondary)).toBe(12);
	expect(githubFailureDetail(failure(429, {})).rateLimited).toBe(true);
	expect(gitRetryAfterSeconds(githubFailureDetail(failure(429, {})))).toBe(5);
	expect(
		gitRetryAfterSeconds(
			githubFailureDetail(failure(429, { "retry-after": "999" })),
		),
	).toBe(30);
});

it("does not call an ordinary refusal a rate limit", () => {
	expect(
		githubFailureDetail(failure(403, { "x-ratelimit-remaining": "4000" })),
	).toMatchObject({ rateLimited: false, rateLimitRemaining: 4000 });
	expect(
		githubFailureDetail(new Response("no", { status: 403 })),
	).toMatchObject({ status: 403, rateLimited: false });
	expect(githubFailureDetail(new Error("boom")).status).toBeNull();
});

it("logs numbers and flags only, never the message, token or repository", () => {
	const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
	logGithubFailure(
		"repository-access",
		"installation",
		githubFailureDetail(failure(403, { "x-ratelimit-remaining": "0" })),
	);
	expect(warn).toHaveBeenCalledTimes(1);
	const line = JSON.stringify(warn.mock.calls[0]);
	expect(line).toContain('"tokenKind":"installation"');
	expect(line).toContain('"status":403');
	expect(line).not.toMatch(/ghs_|acme|secret/);
});
