import { afterEach, expect, it, vi } from "vitest";

const identity = vi.hoisted(() => vi.fn());
vi.mock("../adapters/github/commit-identity", () => ({
	githubCommitIdentityForToken: identity,
}));
vi.mock("../auth/github-connection", () => ({
	githubAccessToken: async () => "token",
}));

import { managedGitAuthorForUser } from "./managed-git-author";

afterEach(() => {
	vi.useRealTimers();
	identity.mockReset();
});

it("asks GitHub once, then again after five minutes", async () => {
	vi.useFakeTimers();
	const author = { name: "Ada", email: "ada@example.com" };
	identity.mockResolvedValue(author);
	expect(await managedGitAuthorForUser("ada")).toEqual(author);
	expect(await managedGitAuthorForUser("ada")).toEqual(author);
	expect(identity).toHaveBeenCalledTimes(1);
	vi.advanceTimersByTime(5 * 60_000);
	await managedGitAuthorForUser("ada");
	expect(identity).toHaveBeenCalledTimes(2);
});

it("remembers GitHub's no, but not a failed connection", async () => {
	identity.mockRejectedValue(Object.assign(new Error("no"), { status: 403 }));
	expect(await managedGitAuthorForUser("refused")).toBeNull();
	expect(await managedGitAuthorForUser("refused")).toBeNull();
	expect(identity).toHaveBeenCalledTimes(1);
	identity.mockRejectedValue(new Error("socket closed"));
	await managedGitAuthorForUser("offline");
	await managedGitAuthorForUser("offline");
	expect(identity).toHaveBeenCalledTimes(3);
});
