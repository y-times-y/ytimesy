import { posix } from "node:path";
import type { MachineProviderKind } from "#/domain/machine-provider";
import {
	HOST_CLONED_CHECKOUT_PATH,
	providerClonedCheckoutPath,
} from "#/domain/project-checkout";
import {
	type Project,
	projectFolderName,
	repositoriesForProject,
} from "#/domain/projects";
import { PROJECT_CWD_PATH } from "../adapters/freestyle/clone-project";
import { repositoryDirectory } from "../adapters/repository-setup";

/**
 * Where each of a chat's repositories is checked out on its machine: the one
 * answer for committing, pushing and reading a turn's work. The machine says
 * where its first repository is (PROJECT_CWD_PATH); before it has, its
 * provider's own place counts. The others are next to the first, except on a
 * workspace host, which clones only the first into /workspace and the rest
 * under the home folder (ensureProjectCheckout).
 */
export async function chatCheckouts(
	host: {
		readTextFile?(providerRef: string, path: string): Promise<string | null>;
	},
	providerRef: string,
	project: Project,
	provider?: MachineProviderKind,
) {
	const recorded = (
		await host.readTextFile?.(providerRef, PROJECT_CWD_PATH)
	)?.trim();
	const first = recorded?.startsWith("/")
		? recorded
		: provider
			? providerClonedCheckoutPath(provider)
			: null;
	return repositoriesForProject(project).map((repo) => ({
		repo,
		directory:
			first && repo.fullName === project.fullName
				? first
				: first && first !== HOST_CLONED_CHECKOUT_PATH
					? posix.join(posix.dirname(first), projectFolderName(repo.fullName))
					: repositoryDirectory(repo.fullName),
	}));
}
