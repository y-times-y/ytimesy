import { repositoryAccessCache } from "../adapters/github/repository-access-cache";

/**
 * A git clone is several requests (refs, then the pack), and the proxy
 * re-checked the user's repository access with GitHub's API on every one: for
 * an installation token that is the installation's whole repository listing, a
 * hundred at a time. Thirty users cloning at once turned that into thousands
 * of API calls and about one request in four failed at `repository-access`
 * (2026-12-05). Reads reuse a granted check for a minute per user,
 * installation and repository; a push is always checked fresh, and a refusal
 * is never kept (repository-access-cache.ts).
 */
const gitReads = repositoryAccessCache<unknown>();

export function gitRepositoryAccess<T>(
	input: {
		readonly access: "read" | "write";
		readonly userId: string;
		readonly installationId: number;
		readonly repositoryId: number;
	},
	check: () => Promise<T>,
	cache: {
		access(
			key: { userId: string; installationId: number; repositoryId: number },
			check: () => Promise<T>,
		): Promise<T>;
	} = gitReads as never,
): Promise<T> {
	if (input.access === "write") return check();
	return cache.access(
		{
			userId: input.userId,
			installationId: input.installationId,
			repositoryId: input.repositoryId,
		},
		check,
	);
}
