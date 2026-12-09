import {
	keepPreviousData,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import {
	Check,
	ChevronDown,
	ExternalLink,
	Folder,
	GitBranch,
	Layers,
	Plus,
	RefreshCw,
	Search,
} from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/components/ui/popover";
import {
	addedProjectBranch,
	GITHUB_LIST_UNREACHABLE,
	githubRepositoryListMessage,
	projectPickerSections,
	scratchRepositoryName,
} from "#/domain/add-project";
import type { Project, RepositoryChoice } from "#/domain/projects";
import { useInDesktopApp } from "../analytics/usage-choice";
import { AddProjectForm } from "../projects/add-project-form";
import {
	isUnreachableRead,
	requestJson,
	retryTransientRead,
	transientReadRetryDelay,
} from "../projects/api";
import { useGithubConnectionNotice } from "../projects/github-connection-notice";
import { refreshAfterProjectAdded } from "../workspace/live-freshness";

// The desktop app's folder step loads only there (it is not part of the entry).
const OpenFolderButton = lazy(() =>
	import("../projects/open-folder").then((module) => ({
		default: module.OpenFolderButton,
	})),
);

export function ProjectPicker({
	projects,
	selectedProject,
	onSelectProject,
	open,
	onOpenChange,
}: {
	projects: Project[];
	selectedProject?: Project;
	onSelectProject: (id: string) => void;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
}) {
	const queryClient = useQueryClient();
	const desktop = useInDesktopApp();
	const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
	const pickerOpen = open ?? uncontrolledOpen;
	function setPickerOpen(next: boolean) {
		onOpenChange?.(next);
		if (open === undefined) setUncontrolledOpen(next);
	}
	const [query, setQuery] = useState("");
	const [creating, setCreating] = useState(false);
	const [addingProject, setAddingProject] = useState(false);
	const [scratchName, setScratchName] = useState("");
	const [connectionNotice, dismissConnectionNotice] =
		useGithubConnectionNotice();
	const repositories = useQuery({
		queryKey: ["github", "repositories"],
		queryFn: () =>
			requestJson<{
				repositories: RepositoryChoice[];
				installationUrl: string;
				/** False when GitHub would refuse: the app lacks the Administration permission. */
				canCreateRepository?: boolean;
			}>("/api/github/repositories"),
		// A dropped fetch (Safari "Load failed") is not a missing GitHub connection.
		retry: retryTransientRead,
		retryDelay: transientReadRetryDelay,
		// An answer of "connect GitHub first" stays until the connect flow
		// reloads the page: the composer remounting (each chat or project
		// switch) does not ask GitHub again.
		retryOnMount: false,
		// Loaded with the composer and cached, so opening the picker never waits on GitHub.
		staleTime: 5 * 60_000,
		placeholderData: keepPreviousData,
	});
	// "Add from GitHub" installs the app in another tab; the cached list
	// (staleTime) would otherwise hide the new account's repositories until
	// it expires. Coming back to this tab asks GitHub again.
	const installOpened = useRef(false);
	const { refetch: refetchRepositories } = repositories;
	useEffect(() => {
		const returned = () => {
			if (!installOpened.current || document.visibilityState !== "visible")
				return;
			installOpened.current = false;
			void refetchRepositories();
		};
		window.addEventListener("focus", returned);
		document.addEventListener("visibilitychange", returned);
		return () => {
			window.removeEventListener("focus", returned);
			document.removeEventListener("visibilitychange", returned);
		};
	}, [refetchRepositories]);
	const connection = useMutation({
		mutationFn: () => requestJson<{ url: string }>("/api/github/connect", {}),
		onSuccess: ({ url }) => {
			window.location.assign(url);
		},
	});
	const save = useMutation({
		mutationFn: (repository: RepositoryChoice) =>
			requestJson<Project>("/api/projects", {
				installationId: repository.installationId,
				repositoryId: repository.repositoryId,
				branch: addedProjectBranch(repository),
			}),
		onSuccess: async (project) => {
			await refreshAfterProjectAdded(queryClient);
			onSelectProject(project.id);
			setPickerOpen(false);
			setQuery("");
		},
	});
	const create = useMutation({
		mutationFn: (name: string) =>
			requestJson<Project>("/api/github/repositories", { name }),
		onSuccess: async (project) => {
			await refreshAfterProjectAdded(queryClient);
			await queryClient.invalidateQueries({
				queryKey: ["github", "repositories"],
			});
			onSelectProject(project.id);
			setPickerOpen(false);
			setQuery("");
			setCreating(false);
			setScratchName("");
		},
	});
	const sections = useMemo(
		() =>
			projectPickerSections({
				projects,
				repositories: repositories.data?.repositories ?? [],
				query,
				selectedProjectId: selectedProject?.id,
			}),
		[projects, query, repositories.data?.repositories, selectedProject?.id],
	);
	const firstProject = !selectedProject && projects.length === 0;
	const triggerLabel =
		selectedProject?.name ||
		selectedProject?.fullName ||
		(firstProject ? FIRST_PROJECT_LABEL : "Select project");
	const scratch = scratchRepositoryName(scratchName);
	// GitHub refuses ytimesy's request to create a repository unless its app
	// has the Administration permission: then "New repo" points to GitHub.
	const canCreate = repositories.data?.canCreateRepository !== false;

	function choose(row: (typeof sections.projects)[number]) {
		if (row.project) {
			onSelectProject(row.project.id);
			setPickerOpen(false);
			setQuery("");
			return;
		}
		if (row.repository) save.mutate(row.repository);
	}

	return (
		<Popover
			open={pickerOpen}
			onOpenChange={(next) => {
				setPickerOpen(next);
				if (!next) {
					dismissConnectionNotice();
					setQuery("");
					setCreating(false);
					setAddingProject(false);
					setScratchName("");
				}
			}}
		>
			<PopoverTrigger
				className="context-select project-select"
				aria-label="Project"
				// No project yet: the workspace's one call to action, drawn as a pill.
				data-empty={firstProject || undefined}
				title={triggerLabel}
			>
				<GitBranch size={14} />
				<span>{triggerLabel}</span>
				<ChevronDown className="size-3" />
			</PopoverTrigger>
			<PopoverContent
				side="bottom"
				align="start"
				collisionPadding={12}
				// Always opens below the trigger and scrolls within the space there.
				avoidCollisions={false}
				className="project-picker"
				data-creating={addingProject || undefined}
			>
				{addingProject ? (
					<AddProjectForm
						variant="sidebar"
						onCancel={() => setAddingProject(false)}
						onAdded={async (project) => {
							await refreshAfterProjectAdded(queryClient);
							onSelectProject(project.id);
							setAddingProject(false);
							setPickerOpen(false);
						}}
					/>
				) : (
					<>
						<label className="model-picker-search project-picker-search">
							<Search size={16} aria-hidden="true" />
							<input
								type="search"
								placeholder="Search projects and repositories"
								value={query}
								onChange={(event) => setQuery(event.target.value)}
								aria-label="Search projects and repositories"
							/>
						</label>
						<div
							className="project-picker-list"
							role="listbox"
							aria-label="Projects"
						>
							{sections.projects.length ? (
								<>
									<p className="project-picker-heading">Projects</p>
									{sections.projects.map((row) => (
										<PickerRow
											key={row.key}
											row={row}
											disabled={save.isPending || create.isPending}
											onChoose={() => choose(row)}
										/>
									))}
								</>
							) : null}
							<div className="project-picker-heading-row">
								<p className="project-picker-heading">GitHub repositories</p>
								<button
									type="button"
									className="project-picker-refresh"
									aria-label="Refresh repositories"
									title="Refresh repositories"
									disabled={repositories.isFetching}
									onClick={() => void repositories.refetch()}
								>
									<RefreshCw
										size={14}
										data-spinning={repositories.isFetching || undefined}
									/>
								</button>
							</div>
							{repositories.isPending ? (
								<div className="project-picker-skeleton" aria-busy="true">
									<span />
									<span />
									<span />
								</div>
							) : (
								sections.repositories.map((row) => (
									<PickerRow
										key={row.key}
										row={row}
										disabled={save.isPending || create.isPending}
										adding={
											save.isPending &&
											save.variables?.repositoryId ===
												row.repository?.repositoryId
										}
										onChoose={() => choose(row)}
									/>
								))
							)}
							{!repositories.isPending && sections.repositories.length === 0 ? (
								<p className="project-picker-empty">
									{githubRepositoryListMessage({
										query,
										loaded: Boolean(repositories.data),
										unreachable: isUnreachableRead(repositories.error),
										errorMessage: repositories.error?.message,
										hasProjects: projects.length > 0,
									})}
								</p>
							) : null}
						</div>
						{creating && !canCreate ? (
							<p className="project-picker-create-elsewhere" role="status">
								ytimesy can't create repositories on GitHub.{" "}
								<a
									href={NEW_REPOSITORY_URL}
									target="_blank"
									rel="noreferrer"
									onClick={() => setCreating(false)}
								>
									Create on GitHub
									<ExternalLink size={12} aria-hidden="true" />
								</a>
							</p>
						) : creating ? (
							<form
								className="project-picker-create"
								onSubmit={(event) => {
									event.preventDefault();
									if (scratch) create.mutate(scratch);
								}}
							>
								<input
									type="text"
									placeholder="Repository name"
									value={scratchName}
									onChange={(event) => setScratchName(event.target.value)}
									aria-label="New repository name"
								/>
								<button type="submit" disabled={!scratch || create.isPending}>
									{create.isPending ? "Creating…" : "Create"}
								</button>
								<button type="button" onClick={() => setCreating(false)}>
									Cancel
								</button>
							</form>
						) : null}
						<div className="project-picker-actions">
							{desktop ? (
								<Suspense fallback={null}>
									<OpenFolderButton
										projects={projects}
										onOpened={(project) => {
											onSelectProject(project.id);
											setPickerOpen(false);
										}}
									/>
								</Suspense>
							) : null}
							{creating ? null : (
								<button type="button" onClick={() => setCreating(true)}>
									<Plus size={16} />
									New repo
								</button>
							)}
							{repositories.data?.installationUrl ? (
								<a
									href={repositories.data.installationUrl}
									target="_blank"
									rel="noreferrer"
									onClick={() => {
										installOpened.current = true;
									}}
								>
									<ExternalLink size={16} />
									Add from GitHub
								</a>
							) : isUnreachableRead(repositories.error) ? (
								<button
									type="button"
									disabled={repositories.isFetching}
									onClick={() => void repositories.refetch()}
								>
									<RefreshCw size={16} />
									{repositories.isFetching ? "Retrying…" : "Retry"}
								</button>
							) : (
								<button
									type="button"
									disabled={connection.isPending}
									onClick={() => connection.mutate()}
								>
									<ExternalLink size={16} />
									{connection.isPending ? "Opening GitHub…" : "Connect GitHub"}
								</button>
							)}
							<button type="button" onClick={() => setAddingProject(true)}>
								<Layers size={16} />
								Multi-repo
							</button>
						</div>
						{/* A failed repository list explains itself in the list above. */}
						{save.error ||
						create.error ||
						connection.error ||
						connectionNotice ? (
							<p className="project-picker-error" role="alert">
								{shownReadError(save.error) ||
									shownReadError(create.error) ||
									shownReadError(connection.error) ||
									connectionNotice}
							</p>
						) : null}
					</>
				)}
			</PopoverContent>
		</Popover>
	);
}

/** One repository row: name first, owner as secondary text, like the model picker. */
export function PickerRow({
	row,
	disabled,
	adding = false,
	onChoose,
}: {
	row: {
		fullName: string;
		selected: boolean;
		project?: { localFolderId?: string | null };
	};
	disabled: boolean;
	/** The server is making this repository a project. */
	adding?: boolean;
	onChoose: () => void;
}) {
	const slash = row.fullName.indexOf("/");
	const name =
		slash > 0 && !row.project?.localFolderId
			? row.fullName.slice(slash + 1)
			: row.fullName;
	// A folder on this computer is not a GitHub repository: its own icon, and
	// "Folder" where a repository shows its owner.
	const folder = Boolean(row.project?.localFolderId);
	const owner = folder
		? "Folder"
		: slash > 0
			? row.fullName.slice(0, slash)
			: undefined;
	return (
		<button
			type="button"
			role="option"
			aria-selected={row.selected}
			className="project-picker-choice"
			data-selected={row.selected ? "true" : undefined}
			disabled={disabled}
			aria-busy={adding || undefined}
			onClick={onChoose}
			title={row.fullName}
		>
			{folder ? (
				<Folder size={16} aria-hidden="true" />
			) : (
				<GitBranch size={16} aria-hidden="true" />
			)}
			<span className="project-picker-name">
				<strong>{name}</strong>
				{owner ? <small>{owner}</small> : null}
			</span>
			{adding ? (
				<small className="project-picker-adding">Adding…</small>
			) : row.selected ? (
				<Check size={14} aria-hidden="true" />
			) : null}
		</button>
	);
}

/** The trigger's label before the account has any project. */
export const FIRST_PROJECT_LABEL = "Add repository";

/** GitHub's own new-repository page, private by default. */
const NEW_REPOSITORY_URL = "https://github.com/new?visibility=private";

function shownReadError(error: Error | null | undefined) {
	if (!error) return undefined;
	return isUnreachableRead(error) ? GITHUB_LIST_UNREACHABLE : error.message;
}
