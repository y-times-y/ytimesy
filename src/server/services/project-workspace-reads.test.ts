import { expect, it, vi } from "vitest";

const github = vi.hoisted(() => ({
	repositoryBranchSha: vi.fn(async () => "b".repeat(40)),
	repositoryFileAtCommit: vi.fn(),
	authorizedRepository: vi.fn(),
}));
const mint = vi.hoisted(() => vi.fn(async () => "ghs_read"));
vi.mock("#/server/adapters/github", () => github);
vi.mock("../adapters/github", () => github);
vi.mock("#/server/adapters/github/installation-token", () => ({
	githubInstallationAccessToken: mint,
}));

import { checkoutGitHubReads } from "./project-workspace";

const checkout = {
	installationId: "7",
	name: "app",
	fullName: "acme/app",
	branch: "main",
};

it("a new chat's pinned base: the second chat in a burst costs no GitHub call and no token mint", async () => {
	const first = await checkoutGitHubReads(checkout).baseRevision();
	const second = await checkoutGitHubReads(checkout).baseRevision();
	expect(first).toBe("b".repeat(40));
	expect(second).toBe(first);
	expect(github.repositoryBranchSha).toHaveBeenCalledTimes(1);
	expect(github.repositoryBranchSha).toHaveBeenCalledWith(
		"ghs_read",
		"acme/app",
		"main",
	);
	expect(mint).toHaveBeenCalledTimes(1);
});

it("another repository or branch is read on its own", async () => {
	github.repositoryBranchSha.mockClear();
	await checkoutGitHubReads({ ...checkout, branch: "dev" }).baseRevision();
	await checkoutGitHubReads({
		...checkout,
		fullName: "acme/other",
		name: "other",
	}).baseRevision();
	expect(github.repositoryBranchSha).toHaveBeenCalledTimes(2);
});
