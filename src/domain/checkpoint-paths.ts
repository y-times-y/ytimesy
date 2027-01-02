import type { MachineProviderKind } from "./machine-provider";
import {
	HOST_CLONED_CHECKOUT_PATH,
	projectCheckoutPath,
} from "./project-checkout";
import { checkoutFolder, type ProjectRepository } from "./projects";

/**
 * The home folder of each provider's machines, where a turn clones a project's
 * repositories: a Freestyle machine's user, and the "agent" user of a workspace
 * host's image (infra/workspace-host/Dockerfile). For work with no machine to
 * ask; two-repositories.container.test.ts checks it against the image.
 */
export function providerHome(provider: MachineProviderKind) {
	return provider === "ec2" ? "/home/agent" : "/home/ubuntu";
}

/**
 * Where each of the project's repositories lives on a machine of this
 * provider, in the project's order: on Freestyle every one is under
 * /home/ubuntu; on EC2 the host cloned the primary into /workspace and the
 * turn clones the others under the agent user's home. A checkpoint captures
 * these directories, so a wrong one fails every capture (2026-11-30: EC2
 * chats were captured at /home/ubuntu/<repo>, which does not exist there).
 */
export function checkpointRepositoryPaths(
	repositories: readonly Pick<ProjectRepository, "fullName" | "folder">[],
	primaryFullName: string,
	provider: MachineProviderKind,
): string[] {
	return repositories.map((repository) => {
		return provider === "ec2" && repository.fullName === primaryFullName
			? HOST_CLONED_CHECKOUT_PATH
			: projectCheckoutPath(providerHome(provider), checkoutFolder(repository));
	});
}

type CapturedWorkspace = {
	repositories?: { path?: unknown }[];
	[key: string]: unknown;
};

/**
 * A captured workspace (the guest's JSON) with each repository moved to where
 * it lives on the machine it is restored onto: a chat whose EC2 host was lost
 * is restored onto a Freestyle copy, where /workspace becomes
 * /home/ubuntu/<repo>. A path that is no repository of the project is left as
 * it is, so the restore refuses it.
 */
export function checkpointForProvider(
	workspace: string,
	repositories: readonly Pick<ProjectRepository, "fullName" | "folder">[],
	primaryFullName: string,
	target: MachineProviderKind,
): string {
	const captured = JSON.parse(workspace) as CapturedWorkspace;
	const sources = (["freestyle", "ec2"] as const).map((provider) =>
		checkpointRepositoryPaths(repositories, primaryFullName, provider),
	);
	const targets = checkpointRepositoryPaths(
		repositories,
		primaryFullName,
		target,
	);
	for (const repository of captured.repositories ?? []) {
		for (const paths of sources) {
			const index = paths.indexOf(String(repository.path));
			if (index !== -1) {
				repository.path = targets[index];
				break;
			}
		}
	}
	return JSON.stringify(captured);
}
