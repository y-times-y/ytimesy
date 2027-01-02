import {
	type Project,
	type RepositoryChoice,
	repositoriesForProject,
} from "./projects";

type AddProjectPhase = "loading" | "connect" | "choose" | "retry";

/** Shown when the repository list request died in the browser, not when GitHub refused. */
export const GITHUB_LIST_UNREACHABLE = "Couldn't reach GitHub.";

export function addProjectPhase(input: {
	readonly loading: boolean;
	readonly githubReady: boolean;
	/** The list request never got a response. Not a reason to ask for a new connection. */
	readonly unreachable?: boolean;
}): AddProjectPhase {
	if (input.loading) return "loading";
	if (!input.githubReady && input.unreachable) return "retry";
	if (!input.githubReady) return "connect";
	return "choose";
}

export function addProjectCopy(phase: AddProjectPhase) {
	if (phase === "connect") {
		return {
			title: "Connect GitHub",
			description:
				"Grant ytimesy access to the repositories you want to work on.",
		};
	}
	if (phase === "retry") {
		return {
			title: "GitHub",
			description: GITHUB_LIST_UNREACHABLE,
		};
	}
	return {
		title: "Add project",
		description: "Select repositories to share one project environment.",
	};
}

/** GitHub asks which repositories: with all of them, new ones show up too. */
export const CONNECT_GITHUB_HINT =
	"GitHub asks which repositories ytimesy may use. Pick All, and new ones show up here too.";

/** Empty-state copy for the repository list beside the composer. */
export function githubRepositoryListMessage(input: {
	readonly query: string;
	readonly loaded: boolean;
	readonly unreachable: boolean;
	readonly errorMessage?: string;
	/** False for an account without projects: the app reaches no repository yet. */
	readonly hasProjects?: boolean;
}): string {
	if (input.query.trim()) return "No repositories match.";
	if (input.loaded)
		return input.hasProjects === false
			? "ytimesy can’t see any repositories yet. Add some from GitHub."
			: "Every repository is already a project.";
	if (input.unreachable) return GITHUB_LIST_UNREACHABLE;
	return input.errorMessage && !/^connect github/i.test(input.errorMessage)
		? input.errorMessage
		: CONNECT_GITHUB_HINT;
}

export function addedProjectBranch(
	repository: Pick<
		RepositoryChoice,
		"fullName" | "repositoryId" | "defaultBranch"
	>,
) {
	return repository.defaultBranch;
}

export function filterRepositories(
	repositories: readonly RepositoryChoice[],
	query: string,
): RepositoryChoice[] {
	const needle = query.trim().toLowerCase();
	if (!needle) return [...repositories];
	return repositories.filter((repository) =>
		repository.fullName.toLowerCase().includes(needle),
	);
}

export function repositoryChoiceValue(repository: RepositoryChoice) {
	return `${repository.installationId}:${repository.repositoryId}`;
}

function filterProjects(
	projects: readonly Project[],
	query: string,
): Project[] {
	const needle = query.trim().toLowerCase();
	if (!needle) return [...projects];
	return projects.filter((project) =>
		[
			project.name,
			project.fullName,
			...(project.repositories?.map((repo) => repo.fullName) ?? []),
		].some((name) => name?.toLowerCase().includes(needle)),
	);
}

export function scratchRepositoryName(value: string) {
	const name = value.trim();
	return /^[A-Za-z0-9_.-]{1,100}$/.test(name) ? name : null;
}

/** The project that already holds exactly this one repository, named or not.
 * Adding the same repository again reuses it instead of creating a duplicate. */
export function singleRepositoryProject(
	projects: readonly Project[],
	repositoryId: number,
): Project | undefined {
	return projects.find((project) => {
		const repositories = repositoriesForProject(project);
		return (
			repositories.length === 1 &&
			repositories[0]?.repositoryId === repositoryId
		);
	});
}

type ProjectPickerRow = {
	readonly key: string;
	readonly fullName: string;
	readonly selected: boolean;
	readonly project?: Project;
	readonly repository?: RepositoryChoice;
};

export function projectPickerRows(input: {
	readonly projects: readonly Project[];
	readonly repositories: readonly RepositoryChoice[];
	readonly query: string;
	readonly selectedProjectId?: string;
}): ProjectPickerRow[] {
	const claimed = new Set<string>();
	const rows: ProjectPickerRow[] = [];
	for (const repository of filterRepositories(
		input.repositories,
		input.query,
	)) {
		const project = singleRepositoryProject(
			input.projects,
			repository.repositoryId,
		);
		if (project) claimed.add(project.id);
		rows.push({
			key: repositoryChoiceValue(repository),
			fullName: project?.name || repository.fullName,
			selected: Boolean(project) && project?.id === input.selectedProjectId,
			project,
			repository,
		});
	}
	for (const project of filterProjects(input.projects, input.query)) {
		if (claimed.has(project.id)) continue;
		rows.push({
			key: project.id,
			fullName: project.name || project.fullName,
			selected: project.id === input.selectedProjectId,
			project,
		});
	}
	return rows.sort((left, right) =>
		left.fullName.localeCompare(right.fullName),
	);
}

/** Picker sections that never reshuffle while repositories load: added projects
 * first (the selected one pinned on top), then GitHub repositories not yet added. */
export function projectPickerSections(input: {
	readonly projects: readonly Project[];
	readonly repositories: readonly RepositoryChoice[];
	readonly query: string;
	readonly selectedProjectId?: string;
}) {
	const rows = projectPickerRows(input);
	return {
		projects: rows
			.filter((row) => row.project)
			.sort((left, right) => Number(right.selected) - Number(left.selected)),
		repositories: rows.filter((row) => !row.project),
	};
}

type ProjectChoice = {
	readonly project: Project;
	readonly name: string;
	/** The repository's owner, so two same-named repositories can be told apart. */
	readonly owner?: string;
	readonly selected: boolean;
};

/** The picker's one flat list: the person's projects matching the query (name,
 * owner/repo), by name, the selected one pinned on top. */
export function projectChoices(input: {
	readonly projects: readonly Project[];
	readonly query: string;
	readonly selectedProjectId?: string;
}): ProjectChoice[] {
	const rows = filterProjects(input.projects, input.query).map((project) => {
		const repositories = repositoriesForProject(project);
		const slash = project.fullName.indexOf("/");
		return {
			project,
			name: project.name || project.fullName,
			owner:
				repositories.length === 1 && slash > 0
					? project.fullName.slice(0, slash)
					: undefined,
			selected: project.id === input.selectedProjectId,
		};
	});
	return rows.sort(
		(left, right) =>
			Number(right.selected) - Number(left.selected) ||
			left.name.localeCompare(right.name) ||
			left.project.fullName.localeCompare(right.project.fullName),
	);
}

/** "My new app" is "My-new-app" on GitHub; null while it is no name yet. */
export const repositoryName = (typed: string) =>
	scratchRepositoryName(typed.trim().replace(/\s+/g, "-"));

/** GitHub's own form with the name filled in, for when ytimesy may not create it. */
export const newRepositoryUrl = (name: string) =>
	`https://github.com/new?visibility=private&name=${encodeURIComponent(name)}`;

/** The repository made meanwhile under that name; null when ytimesy cannot see it. */
export function madeMeanwhile(
	before: readonly RepositoryChoice[],
	now: readonly RepositoryChoice[],
	name: string,
): RepositoryChoice | null {
	const known = new Set(before.map(({ repositoryId }) => repositoryId));
	const end = `/${name}`.toLowerCase();
	return (
		now.find(
			({ repositoryId, fullName }) =>
				!known.has(repositoryId) && fullName.toLowerCase().endsWith(end),
		) ?? null
	);
}
