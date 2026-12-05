import { ec2WorkspacesAllowedFor } from "#/domain/machine-provider";
import type { EnvironmentBuildInput } from "#/server/services/environment-build";
import {
	decideEnvironmentBuildProvider,
	ec2CheckoutOf,
} from "#/server/services/workspace-placement";
import { githubInstallationAccessToken } from "../github/installation-token";
import type { WorkspaceRuntime } from "../workspace-runtime";
import { ec2BuildRuntime } from "./environment-runtime";
import { ec2PlacementContext } from "./placement-live";

type BuildSettings = Parameters<typeof ec2PlacementContext>[0] & {
	/** Off unless "1" or "true": a setup build runs on EC2 only then. */
	readonly YTIMESY_EC2_BUILDS?: string;
};

const buildsOn = (env: BuildSettings) =>
	["1", "true"].includes((env.YTIMESY_EC2_BUILDS ?? "").trim().toLowerCase());

/**
 * Whether this project's setup build runs on EC2: the flag is on, the project
 * has exactly one repository (a chat's checkout is one repository), and a new
 * chat of the user would be placed on EC2. Any failure answers false, so the
 * build runs on Freestyle as before.
 */
export async function buildsOnEc2(
	input: Pick<EnvironmentBuildInput, "userId" | "repositories">,
	env: BuildSettings = process.env,
) {
	if (!buildsOn(env) || input.repositories.length !== 1) return false;
	try {
		const context = ec2PlacementContext(env);
		if (!context) return false;
		return (
			(await decideEnvironmentBuildProvider({
				userId: input.userId,
				ec2: {
					...context.settings,
					...ec2WorkspacesAllowedFor(env, input.userId),
				},
				reads: context.reads,
			})) === "ec2"
		);
	} catch {
		return false;
	}
}

/** The EC2 runtime for a build that chose EC2: its workspace clones the one repository, read-only. */
export async function ec2EnvironmentBuildRuntime(
	input: Pick<EnvironmentBuildInput, "projectId" | "repositories">,
	env: BuildSettings = process.env,
): Promise<WorkspaceRuntime> {
	const context = ec2PlacementContext(env);
	const repo = input.repositories[0];
	if (!context || !repo || input.repositories.length !== 1)
		throw new Error("This build cannot run on EC2.");
	const name = repo.fullName.split("/")[1] ?? repo.fullName;
	const token = await githubInstallationAccessToken(repo.installationId, {
		repositoryNames: [name],
		contents: "read",
	});
	return ec2BuildRuntime(context.ec2, {
		projectId: input.projectId,
		checkout: ec2CheckoutOf(
			{ fullName: repo.fullName, branch: repo.branch },
			token,
		),
	});
}
