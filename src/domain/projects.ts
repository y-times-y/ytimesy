import { z } from "zod";
import type { MachineSizeId } from "./machine-size";
import type { SuperAgent } from "./super-agents";
export const projectSelection = z.object({
	installationId: z.number().int().positive().safe(),
	repositoryId: z.number().int().positive().safe(),
	branch: z.string().min(1).max(255),
});
export type ProjectSelection = z.infer<typeof projectSelection>;
export const projectGroupSelection = z
	.object({
		name: z.string().trim().min(1).max(100),
		repositories: z.array(projectSelection).min(1).max(10),
	})
	.strict()
	.superRefine((selection, ctx) => {
		if (
			new Set(selection.repositories.map((repo) => repo.repositoryId)).size !==
			selection.repositories.length
		)
			ctx.addIssue({
				code: "custom",
				message: "Select each repository only once.",
			});
	});
export type ProjectGroupSelection = z.infer<typeof projectGroupSelection>;
export interface ProjectRepository {
	repositoryId: number;
	installationId: number;
	fullName: string;
	branch: string;
	/**
	 * Its folder on the project's machines, when that is not its current name:
	 * a repository renamed on GitHub keeps the folder it was added with.
	 */
	folder?: string | null;
}
export interface RepositoryChoice {
	installationId: number;
	repositoryId: number;
	fullName: string;
	defaultBranch: string;
	/** From GitHub's listing, when known. */
	private?: boolean;
}
export interface Project {
	/** The project's machine size; absent (older rows, tests) means the default. */
	readonly machineSize?: MachineSizeId | null;
	/**
	 * A Y project (project.y_enabled): its Super agent and threads have their
	 * own sidebar sections. Known with the project, so the sidebar's layout
	 * never waits for the project's chat list to say so.
	 */
	readonly yEnabled?: boolean;
	/** A Y project's cloud Super agent chat, when it has one. */
	readonly ySquaredId?: string | null;
	/**
	 * Every Super agent chat of a Y project (the cloud one and its computers'):
	 * the open chat is a Super agent when its id is one of these, before any
	 * chat list says so.
	 */
	readonly ySquaredIds?: readonly string[] | null;
	/**
	 * The person archived the project's first Super agent: it has no live one
	 * and none is on its way (restoring it, or turning Y off and on, brings it back).
	 */
	readonly ySquaredArchived?: boolean | null;
	/** A computer's project: the app on it can archive the first Super agent too (an older one refuses). */
	readonly archivesFirstSuperAgent?: boolean;
	/**
	 * The project's cloud Super agents (src/domain/super-agents.ts): the
	 * primary first, then the ones the person added. Absent (older servers,
	 * a computer's project) reads as the one unnamed primary.
	 */
	readonly superAgents?: readonly SuperAgent[] | null;
	/**
	 * A folder on the user's computer (desktop app), not a GitHub repository:
	 * its opaque handle (never the path). Absent on a repository project.
	 */
	readonly localFolderId?: string | null;
	id: string;
	name?: string;
	repositories?: ProjectRepository[];
	repositoryId: number;
	installationId: number;
	fullName: string;
	branch: string;
}

/**
 * The project's GitHub repository as `owner/name`, or null for a folder on a
 * computer: a folder project keeps its folder's name in `fullName`, which is
 * not a repository.
 */
export function projectRepositoryName(
	project: Project | undefined | null,
): string | null {
	if (!project || project.localFolderId) return null;
	return project.fullName.includes("/") ? project.fullName : null;
}

export function repositoriesForProject(project: Project): ProjectRepository[] {
	if (project.localFolderId) return [];
	return project.repositories?.length
		? project.repositories
		: [
				{
					repositoryId: project.repositoryId,
					installationId: project.installationId,
					fullName: project.fullName,
					branch: project.branch,
				},
			];
}

export function projectFolderName(fullName: string) {
	const slash = fullName.lastIndexOf("/");
	return slash === -1 ? fullName : fullName.slice(slash + 1);
}

/** The repository's folder on the project's machines: the one place that decides it. */
export function checkoutFolder(
	repository: Pick<ProjectRepository, "fullName" | "folder">,
) {
	return repository.folder || projectFolderName(repository.fullName);
}

/** The project's first repository as saved, with its folder. */
export function primaryRepository(project: Project) {
	return (
		repositoriesForProject(project).find(
			(repository) => repository.fullName === project.fullName,
		) ?? { fullName: project.fullName, folder: null }
	);
}

export function projectDisplayName(
	project: Pick<Project, "name" | "fullName">,
) {
	return project.name?.trim() || projectFolderName(project.fullName);
}

export function selectedProjectIdAfterDelete(input: {
	readonly projects: readonly { readonly id: string }[];
	readonly selectedProjectId: string | undefined;
	readonly deletedProjectId: string;
}): string | undefined {
	if (input.selectedProjectId !== input.deletedProjectId) {
		return input.selectedProjectId;
	}
	return input.projects.find((project) => project.id !== input.deletedProjectId)
		?.id;
}

export function projectMachineRefsToDestroy(input: {
	readonly sessionProviderRefs: readonly (string | null | undefined)[];
	readonly templateProviderRef: string | null | undefined;
}): string[] {
	return [
		...new Set(
			[...input.sessionProviderRefs, input.templateProviderRef].filter(
				(ref): ref is string => Boolean(ref),
			),
		),
	];
}

/**
 * The project a chat of this folder may start in when it goes to the cloud:
 * one that holds the folder's own repository, the selected one first. Null:
 * none does, and it must not start in another project's repository.
 */
export function cloudProjectOfFolder(
	repository: string | null | undefined,
	selected: Project | null | undefined,
	projects: readonly Project[],
): Project | null {
	const wanted = repository?.trim().toLowerCase();
	if (!wanted) return null;
	const holds = (project: Project) =>
		repositoriesForProject(project).some(
			(held) => held.fullName.trim().toLowerCase() === wanted,
		);
	if (selected && holds(selected)) return selected;
	return projects.find(holds) ?? null;
}
