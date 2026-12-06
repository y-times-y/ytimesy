import { beforeEach, expect, it, vi } from "vitest";

const github = vi.hoisted(() => ({
	authorizedRepository: vi.fn(),
	repositoryBranchSha: vi.fn(),
}));
vi.mock("../github", () => github);

import {
	cachedAuthorizedRepository,
	cachedBranchSha,
	cachedDefaultBranch,
} from "./cached-reads";
import { createSharedGithubReads } from "./shared-read-cache";

const repository = {
	installationId: 7,
	repositoryId: 42,
	fullName: "acme/app",
	defaultBranch: "main",
	private: true,
};
const reads = () => createSharedGithubReads({ shared: null });
const target = { installationId: 7, repositoryId: 42 };

beforeEach(() => {
	github.authorizedRepository.mockReset();
	github.repositoryBranchSha.mockReset();
	github.authorizedRepository.mockResolvedValue(repository);
	github.repositoryBranchSha.mockResolvedValue("a".repeat(40));
});

it("authorized repository: a cache hit mints no token and calls GitHub once", async () => {
	const store = reads();
	const token = vi.fn(async () => "tok");
	const input = { ...target, userId: "u1", token };
	expect(await cachedAuthorizedRepository(input, store)).toEqual(repository);
	expect(await cachedAuthorizedRepository(input, store)).toEqual(repository);
	expect(github.authorizedRepository).toHaveBeenCalledTimes(1);
	expect(github.authorizedRepository).toHaveBeenCalledWith("tok", 7, 42);
	expect(token).toHaveBeenCalledTimes(1);
});

it("authorized repository: a refusal is never kept, and one user's grant never serves another", async () => {
	const store = reads();
	github.authorizedRepository.mockRejectedValueOnce(
		new Response("no", { status: 403 }),
	);
	const token = async () => "tok";
	await expect(
		cachedAuthorizedRepository({ ...target, userId: "u1", token }, store),
	).rejects.toBeInstanceOf(Response);
	await cachedAuthorizedRepository({ ...target, userId: "u1", token }, store);
	expect(github.authorizedRepository).toHaveBeenCalledTimes(2);
	await cachedAuthorizedRepository({ ...target, userId: "u2", token }, store);
	expect(github.authorizedRepository).toHaveBeenCalledTimes(3);
});

it("authorized repository: the synthetic load users share one read, real users never do", async () => {
	// 2026-12-06: 100 load users on one installation and repository each read it again every minute.
	const store = reads();
	const token = async () => "t";
	for (const userId of [
		"ytimesy-load-801",
		"ytimesy-load-802",
		"ytimesy-load-899",
	])
		await cachedAuthorizedRepository({ ...target, userId, token }, store);
	expect(github.authorizedRepository).toHaveBeenCalledTimes(1);
	await cachedAuthorizedRepository(
		{ ...target, userId: "real-1", token },
		store,
	);
	await cachedAuthorizedRepository(
		{ ...target, userId: "real-2", token },
		store,
	);
	expect(github.authorizedRepository).toHaveBeenCalledTimes(3);
});

it("default branch: reads the repository's default branch name, kept 60 s", async () => {
	const store = reads();
	const input = { ...target, userId: "u1", token: async () => "tok" };
	expect(await cachedDefaultBranch(input, store)).toBe("main");
	expect(await cachedDefaultBranch(input, store)).toBe("main");
	expect(github.authorizedRepository).toHaveBeenCalledTimes(1);
});

it("branch sha: one call per installation, repository and branch; a missing branch is not kept", async () => {
	const store = reads();
	const input = {
		scope: "installation",
		installationId: 7,
		fullName: "acme/app",
		branch: "main",
		token: async () => "tok",
	};
	await cachedBranchSha(input, store);
	await cachedBranchSha(input, store);
	expect(github.repositoryBranchSha).toHaveBeenCalledTimes(1);
	await cachedBranchSha({ ...input, branch: "dev" }, store);
	await cachedBranchSha({ ...input, installationId: 8 }, store);
	await cachedBranchSha({ ...input, fullName: "acme/other" }, store);
	await cachedBranchSha({ ...input, scope: "user:u1" }, store);
	expect(github.repositoryBranchSha).toHaveBeenCalledTimes(5);
	github.repositoryBranchSha.mockResolvedValue(null);
	const gone = { ...input, branch: "gone" };
	expect(await cachedBranchSha(gone, store)).toBeNull();
	expect(await cachedBranchSha(gone, store)).toBeNull();
	expect(github.repositoryBranchSha).toHaveBeenCalledTimes(7);
});

it("branch sha: an error is not kept", async () => {
	const store = reads();
	github.repositoryBranchSha.mockRejectedValueOnce(new Error("502"));
	const input = {
		scope: "installation",
		installationId: 7,
		fullName: "acme/app",
		branch: "main",
		token: async () => "tok",
	};
	await expect(cachedBranchSha(input, store)).rejects.toThrow("502");
	expect(await cachedBranchSha(input, store)).toBe("a".repeat(40));
});
