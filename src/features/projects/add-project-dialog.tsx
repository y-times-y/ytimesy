import "./add-project-dialog.css";
import {
	keepPreviousData,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import {
	ExternalLink,
	Folder,
	Layers,
	Plus,
	RefreshCw,
	Search,
	X,
} from "lucide-react";
import { Dialog } from "radix-ui";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
	addedProjectBranch,
	GITHUB_LIST_UNREACHABLE,
	githubRepositoryListMessage,
	projectPickerSections,
	scratchRepositoryName,
} from "#/domain/add-project";
import type { Project, RepositoryChoice } from "#/domain/projects";
import { useInDesktopApp } from "../analytics/usage-choice";
import { refreshAfterProjectAdded } from "../workspace/live-freshness";
import { AddProjectForm } from "./add-project-form";
import {
	isUnreachableRead,
	requestJson,
	retryTransientRead,
	transientReadRetryDelay,
} from "./api";
import { useGithubConnectionNotice } from "./github-connection-notice";

// The desktop app's folder step loads only there (it is not part of the entry).
const OpenFolderButton = lazy(() =>
	import("./open-folder").then((module) => ({
		default: module.OpenFolderButton,
	})),
);

/** GitHub's own new-repository page, private by default. */
const NEW_REPOSITORY_URL = "https://github.com/new?visibility=private";

/**
 * Every way to add a project, in one place: a folder on this computer (the
 * desktop app), a GitHub repository (Connect GitHub first when GitHub is not
 * connected), a new repository, or several repositories as one project. The
 * sidebar's New project and the project picker's New project both open it.
 */
export function AddProjectDialog({
	open,
	onOpenChange,
	projects,
	onAdded,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	projects: readonly Project[];
	/** The project that was added (already in the list): the page selects it. */
	onAdded: (project: Project) => void;
}) {
	return (
		<Dialog.Root open={open} onOpenChange={onOpenChange}>
			<Dialog.Portal>
				<Dialog.Overlay className="add-project-dialog-overlay" />
				<Dialog.Content
					className="add-project-dialog"
					aria-describedby={undefined}
				>
					<AddProjectDialogBody
						projects={projects}
						onAdded={onAdded}
						onClose={() => onOpenChange(false)}
					/>
				</Dialog.Content>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

function AddProjectDialogBody({
	projects,
	onAdded,
	onClose,
}: {
	projects: readonly Project[];
	onAdded: (project: Project) => void;
	onClose: () => void;
}) {
	const queryClient = useQueryClient();
	const desktop = useInDesktopApp();
	const [multi, setMulti] = useState(false);
	const [query, setQuery] = useState("");
	const [creating, setCreating] = useState(false);
	const [scratchName, setScratchName] = useState("");
	const [connectionNotice] = useGithubConnectionNotice();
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
		// An answer of "connect GitHub first" stays until the connect flow reloads the page.
		retryOnMount: false,
		staleTime: 5 * 60_000,
		placeholderData: keepPreviousData,
	});
	// "Add from GitHub" installs the app in another tab; coming back to this
	// tab asks GitHub again, so the new account's repositories show.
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
	const added = async (project: Project) => {
		await refreshAfterProjectAdded(queryClient);
		onAdded(project);
	};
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
		onSuccess: added,
	});
	const create = useMutation({
		mutationFn: (name: string) =>
			requestJson<Project>("/api/github/repositories", { name }),
		onSuccess: async (project) => {
			await queryClient.invalidateQueries({
				queryKey: ["github", "repositories"],
			});
			await added(project);
		},
	});
	const rows = useMemo(
		() =>
			projectPickerSections({
				projects,
				repositories: repositories.data?.repositories ?? [],
				query,
			}).repositories,
		[projects, query, repositories.data?.repositories],
	);
	const scratch = scratchRepositoryName(scratchName);
	// GitHub refuses ytimesy's request to create a repository unless its app
	// has the Administration permission: then "New repo" points to GitHub.
	const canCreate = repositories.data?.canCreateRepository !== false;
	const busy = save.isPending || create.isPending;
	const unreachable = isUnreachableRead(repositories.error);
	const connected = Boolean(repositories.data);

	if (multi) {
		return (
			<AddProjectForm
				variant="sidebar"
				onCancel={() => setMulti(false)}
				onAdded={added}
			/>
		);
	}
	return (
		<>
			<header className="add-project-dialog-header">
				<Dialog.Title>New project</Dialog.Title>
				<Dialog.Close className="add-project-dialog-close" aria-label="Close">
					<X size={16} aria-hidden="true" />
				</Dialog.Close>
			</header>
			<div className="project-picker-actions add-project-dialog-actions">
				{desktop ? (
					<Suspense fallback={null}>
						<OpenFolderButton
							projects={projects}
							onOpened={(project) => void added(project)}
						/>
					</Suspense>
				) : null}
				{creating ? null : (
					<button type="button" onClick={() => setCreating(true)}>
						<Plus size={16} />
						New repo
					</button>
				)}
				{connected && repositories.data?.installationUrl ? (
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
				) : unreachable ? (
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
				<button type="button" onClick={() => setMulti(true)}>
					<Layers size={16} />
					Multi-repo
				</button>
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
			<label className="model-picker-search project-picker-search">
				<Search size={16} aria-hidden="true" />
				<input
					type="search"
					placeholder="Search repositories"
					value={query}
					onChange={(event) => setQuery(event.target.value)}
					aria-label="Search repositories"
				/>
			</label>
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
			<div
				className="project-picker-list add-project-dialog-list"
				role="listbox"
				aria-label="GitHub repositories"
			>
				{repositories.isPending ? (
					<div className="project-picker-skeleton" aria-busy="true">
						<span />
						<span />
						<span />
					</div>
				) : (
					rows.map((row) => {
						const repository = row.repository;
						if (!repository) return null;
						const slash = repository.fullName.indexOf("/");
						const adding =
							save.isPending &&
							save.variables?.repositoryId === repository.repositoryId;
						return (
							<button
								key={row.key}
								type="button"
								role="option"
								aria-selected={false}
								className="project-picker-choice"
								disabled={busy}
								aria-busy={adding || undefined}
								title={repository.fullName}
								onClick={() => save.mutate(repository)}
							>
								<Folder size={16} aria-hidden="true" />
								<span className="project-picker-name">
									<strong>
										{slash > 0
											? repository.fullName.slice(slash + 1)
											: repository.fullName}
									</strong>
									{slash > 0 ? (
										<small>{repository.fullName.slice(0, slash)}</small>
									) : null}
								</span>
								{adding ? (
									<small className="project-picker-adding">Adding…</small>
								) : null}
							</button>
						);
					})
				)}
				{!repositories.isPending && rows.length === 0 ? (
					<p className="project-picker-empty">
						{githubRepositoryListMessage({
							query,
							loaded: connected,
							unreachable,
							errorMessage: repositories.error?.message,
							hasProjects: projects.length > 0,
						})}
					</p>
				) : null}
			</div>
			{save.error ||
			create.error ||
			connection.error ||
			connectionNotice ||
			unreachable ? (
				<p className="project-picker-error" role="alert">
					{shownError(save.error) ||
						shownError(create.error) ||
						shownError(connection.error) ||
						connectionNotice ||
						GITHUB_LIST_UNREACHABLE}
				</p>
			) : null}
			<button
				type="button"
				className="add-project-dialog-done"
				onClick={onClose}
			>
				Cancel
			</button>
		</>
	);
}

function shownError(error: Error | null | undefined) {
	if (!error) return undefined;
	return isUnreachableRead(error) ? GITHUB_LIST_UNREACHABLE : error.message;
}
