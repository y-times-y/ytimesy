import type { RepositoryChoice } from "../../../domain/projects";
import { isLoadUserId } from "../../../domain/test-account";
import { authorizedRepository, repositoryBranchSha } from "../github";
import {
	BRANCH_TIP_TTL_SECONDS,
	DEFAULT_BRANCH_TTL_SECONDS,
	githubReads,
} from "./shared-read-cache";

/**
 * The GitHub reads a new chat and every turn repeat (is this repository
 * usable, what is its default branch, where is this branch now), kept across
 * isolates for a short time (shared-read-cache.ts). The token is a thunk so a
 * hit mints nothing. Reads only: nothing that decides a push, a merge or any
 * other write goes through here, and those callers keep the plain adapters.
 */
type Reads = ReturnType<
	typeof import("./shared-read-cache").createSharedGithubReads
>;

/** `authorizedRepository`, kept 60 s per user, installation and repository. */
export function cachedAuthorizedRepository(
	input: {
		readonly userId: string;
		readonly installationId: number;
		readonly repositoryId: number;
		readonly token: () => Promise<string>;
	},
	reads: Reads = githubReads,
): Promise<RepositoryChoice> {
	return reads.read<RepositoryChoice>(
		{
			namespace: "authorized-repository",
			// The synthetic load users share one installation and repository: one read for all of them, not one each a minute.
			key: [
				isLoadUserId(input.userId) ? "ytimesy-load" : input.userId,
				input.installationId,
				input.repositoryId,
			],
			ttlSeconds: DEFAULT_BRANCH_TTL_SECONDS,
		},
		async () =>
			authorizedRepository(
				await input.token(),
				input.installationId,
				input.repositoryId,
			),
	) as Promise<RepositoryChoice>;
}

/** The repository's default branch name, from the same kept read. */
export async function cachedDefaultBranch(
	input: Parameters<typeof cachedAuthorizedRepository>[0],
	reads: Reads = githubReads,
) {
	return (await cachedAuthorizedRepository(input, reads)).defaultBranch;
}

/**
 * A branch's tip, kept 20 s (it can move). `scope` is "installation" for a
 * read made with the installation's token, else "user:<id>"; null (no such
 * branch) is never kept.
 */
export function cachedBranchSha(
	input: {
		readonly scope: string;
		readonly installationId: number;
		readonly fullName: string;
		readonly branch: string;
		readonly token: () => Promise<string>;
	},
	reads: Reads = githubReads,
): Promise<string | null> {
	return reads.read<string>(
		{
			namespace: "branch-sha",
			key: [
				input.scope,
				input.installationId,
				input.fullName.toLowerCase(),
				input.branch,
			],
			ttlSeconds: BRANCH_TIP_TTL_SECONDS,
		},
		async () =>
			repositoryBranchSha(await input.token(), input.fullName, input.branch),
	);
}
