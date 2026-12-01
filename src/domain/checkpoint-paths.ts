import type { MachineProviderKind } from "./machine-provider";
import {
	HOST_CLONED_CHECKOUT_PATH,
	projectCheckoutPath,
} from "./project-checkout";
import { projectFolderName } from "./projects";

/** The home of an EC2 workspace's user (infra/workspace-host/Dockerfile: "agent"). */
export const EC2_WORKSPACE_HOME = "/home/agent";
/** A Freestyle machine's home, where each repository is cloned. */
const FREESTYLE_HOME = "/home/ubuntu";

/**
 * Where each of the project's repositories lives on a machine of this
 * provider, in the project's order: on Freestyle every one is under
 * /home/ubuntu; on EC2 the host cloned the primary into /workspace and the
 * turn clones the others under the agent user's home. A checkpoint captures
 * these directories, so a wrong one fails every capture (2026-11-30: EC2
 * chats were captured at /home/ubuntu/<repo>, which does not exist there).
 */
export function checkpointRepositoryPaths(
	repositories: readonly { readonly fullName: string }[],
	primaryFullName: string,
	provider: MachineProviderKind,
): string[] {
	return repositories.map((repository) => {
		if (provider !== "ec2")
			return projectCheckoutPath(
				FREESTYLE_HOME,
				projectFolderName(repository.fullName),
			);
		return repository.fullName === primaryFullName
			? HOST_CLONED_CHECKOUT_PATH
			: projectCheckoutPath(
					EC2_WORKSPACE_HOME,
					projectFolderName(repository.fullName),
				);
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
	repositories: readonly { readonly fullName: string }[],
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
