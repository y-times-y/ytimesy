import {
	type Project,
	type ProjectRepository,
	repositoriesForProject,
} from "#/domain/projects";

/** A repository the app can read, as a clicked pull request or issue needs it. */
export type ReadableRepository = {
	readonly fullName: string;
	readonly installationId: number;
	readonly repositoryId: number;
	/** The project it belongs to; absent when it is in none. */
	readonly projectId?: string;
};

type Listed = Pick<
	ProjectRepository,
	"fullName" | "installationId" | "repositoryId"
>;

function named(
	repositories: readonly Listed[],
	fullName: string,
): Omit<ReadableRepository, "projectId"> | undefined {
	const wanted = fullName.toLowerCase();
	for (const { fullName: name, installationId, repositoryId } of repositories)
		if (name.toLowerCase() === wanted && installationId && repositoryId)
			return { fullName: name, installationId, repositoryId };
	return undefined;
}

/**
 * The repository a clicked pull request or issue names, when the app can read
 * it: the open project's own, else one of any other project, else any the
 * GitHub connection reaches (`reachable`, when it is known). A chat in a
 * folder on this computer has no repository of its own, and a reply may name
 * any of the person's repositories: those open in the app too, not on GitHub.
 */
export function referenceRepository(input: {
	readonly fullName: string;
	readonly project?: Project | null;
	readonly projects: readonly Project[];
	readonly reachable?: readonly Listed[];
}): ReadableRepository | undefined {
	const own = input.project ? [input.project] : [];
	for (const project of [...own, ...input.projects]) {
		const found = named(repositoriesForProject(project), input.fullName);
		if (found) return { ...found, projectId: project.id };
	}
	return named(input.reachable ?? [], input.fullName);
}
