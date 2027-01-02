import "./add-project-panel.css";
import {
	keepPreviousData,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { ChevronLeft, RefreshCw } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
	addedProjectBranch,
	GITHUB_LIST_UNREACHABLE,
	githubRepositoryListMessage,
	madeMeanwhile,
	newRepositoryUrl,
	projectPickerSections,
	repositoryName,
} from "#/domain/add-project";
import { installAddress } from "#/domain/github-install";
import type { Project, RepositoryChoice } from "#/domain/projects";
import { useInDesktopApp } from "../analytics/usage-choice";
import { GithubMark } from "../workspace/github-mark";
import { refreshAfterProjectAdded } from "../workspace/live-freshness";
import { AddProjectForm } from "./add-project-form";
import {
	isUnreachableRead,
	requestJson,
	retryTransientRead,
	transientReadRetryDelay,
} from "./api";
import { useGithubConnectionNotice } from "./github-connection-notice";
import { stillHere } from "./still-here";
import {
	type GithubRepositories,
	githubReady,
	useConnectGithub,
} from "./use-connect-github";

// The desktop app's folder step loads only there (it is not part of the entry).
const OpenFolderButton = lazy(() =>
	import("./open-folder").then((module) => ({
		default: module.OpenFolderButton,
	})),
);

/** A repository made on GitHub takes a moment to reach the app's list. */
const LOOKS = 3;
const LOOK_EVERY_MS = 1_500;

/**
 * Every way to add a project, inline in the composer's project picker: a
 * folder on this computer (the desktop app), a GitHub repository (Connect
 * GitHub first when GitHub is not connected), a new repository, or several
 * repositories as one project. The picker's New project opens it.
 */
export function AddProjectPanel({
	projects,
	onAdded,
	onBack,
}: {
	projects: readonly Project[];
	/** The project that was added (already in the list): the page selects it. */
	onAdded: (project: Project) => void;
	/** Back to the project list; absent when there is no list to go back to. */
	onBack?: () => void;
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
		queryFn: () => requestJson<GithubRepositories>("/api/github/repositories"),
		// A dropped fetch (Safari "Load failed") is not a missing GitHub connection.
		retry: retryTransientRead,
		retryDelay: transientReadRetryDelay,
		// An answer of "connect GitHub first" stays until the connect flow reloads the page.
		retryOnMount: false,
		staleTime: 5 * 60_000,
		placeholderData: keepPreviousData,
	});
	// A repository being made on GitHub's own page, in another tab, and the
	// repositories there were before it.
	const [making, setMaking] = useState<{
		readonly name: string;
		readonly before: readonly RepositoryChoice[];
		readonly state: "away" | "looking" | "missing";
	} | null>(null);
	// Something was opened on GitHub in another tab; coming back to this tab
	// asks GitHub again, so what was made or allowed there shows.
	const githubOpened = useRef(false);
	const cameBack = useRef(() => {});
	useEffect(() => {
		const returned = () => {
			if (!githubOpened.current || document.visibilityState !== "visible")
				return;
			githubOpened.current = false;
			cameBack.current();
		};
		window.addEventListener("focus", returned);
		document.addEventListener("visibilitychange", returned);
		return () => {
			window.removeEventListener("focus", returned);
			document.removeEventListener("visibilitychange", returned);
		};
	}, []);
	const added = async (project: Project, here = stillHere()) => {
		await refreshAfterProjectAdded(queryClient);
		// A chat the person opened meanwhile stays open.
		if (here()) onAdded(project);
	};
	const connection = useConnectGithub(repositories.data);
	const save = useMutation({
		mutationFn: (repository: RepositoryChoice) =>
			requestJson<Project>("/api/projects", {
				installationId: repository.installationId,
				repositoryId: repository.repositoryId,
				branch: addedProjectBranch(repository),
			}),
		onMutate: () => stillHere(),
		onSuccess: (project, _repository, here) => added(project, here),
	});
	const create = useMutation({
		mutationFn: (name: string) =>
			requestJson<Project>("/api/github/repositories", { name }),
		onMutate: () => stillHere(),
		onSuccess: async (project, _name, here) => {
			await queryClient.invalidateQueries({
				queryKey: ["github", "repositories"],
			});
			await added(project, here);
		},
	});
	/** The new repository, added as soon as the app can see it. */
	const look = async (made: NonNullable<typeof making>) => {
		setMaking({ ...made, state: "looking" });
		for (let n = 1; ; n += 1) {
			const now = await repositories.refetch();
			const found = madeMeanwhile(
				made.before,
				now.data?.repositories ?? [],
				made.name,
			);
			if (found) {
				setMaking(null);
				setCreating(false);
				setScratchName("");
				return save.mutate(found);
			}
			if (n === LOOKS) return setMaking({ ...made, state: "missing" });
			await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS));
		}
	};
	cameBack.current = () => {
		if (making) void look(making);
		else void repositories.refetch();
	};
	const openGithub = (url: string) => {
		githubOpened.current = true;
		window.open(url, "_blank", "noopener,noreferrer");
	};
	const makeOnGithub = (name: string) => {
		setMaking({
			name,
			before: repositories.data?.repositories ?? [],
			state: "away",
		});
		openGithub(newRepositoryUrl(name));
	};
	const rows = useMemo(
		() =>
			projectPickerSections({
				projects,
				repositories: repositories.data?.repositories ?? [],
				query,
			}).repositories,
		[projects, query, repositories.data?.repositories],
	);
	const scratch = repositoryName(scratchName);
	// GitHub refuses ytimesy's request to create a repository unless its app
	// has the Administration permission: then it is made on GitHub's own page,
	// with the name filled in, and added here on the way back.
	const canCreate = repositories.data?.canCreateRepository !== false;
	const looking = making?.state === "looking";
	const busy = save.isPending || create.isPending || looking;
	const unreachable = isUnreachableRead(repositories.error);
	const connected = githubReady(repositories.data);
	// The one thing to do first: there is nothing to search or make yet.
	const unconnected = !connected && !repositories.isPending && !unreachable;
	const installationUrl = repositories.data
		? installAddress(
				repositories.data.installationUrl,
				desktop ? "desktop" : "web",
			)
		: undefined;

	if (multi) {
		return (
			<AddProjectForm
				variant="sidebar"
				onCancel={() => setMulti(false)}
				onAdded={(project) => added(project)}
			/>
		);
	}
	return (
		<>
			<header className="add-project-panel-header">
				{onBack ? (
					<button
						type="button"
						className="add-project-panel-back"
						aria-label="Back to projects"
						onClick={onBack}
					>
						<ChevronLeft size={14} aria-hidden="true" />
					</button>
				) : null}
				<h2>New project</h2>
			</header>
			<div className="add-project-panel-actions">
				{desktop ? (
					<Suspense fallback={null}>
						<OpenFolderButton
							projects={projects}
							onOpened={(project) => void added(project)}
						/>
					</Suspense>
				) : null}
				{connected && !creating ? (
					<button type="button" onClick={() => setCreating(true)}>
						New repo
					</button>
				) : null}
				{connected && installationUrl ? (
					<a
						href={installationUrl}
						target="_blank"
						rel="noreferrer"
						onClick={() => {
							githubOpened.current = true;
						}}
					>
						Add from GitHub
					</a>
				) : unreachable ? (
					<button
						type="button"
						disabled={repositories.isFetching}
						onClick={() => void repositories.refetch()}
					>
						{repositories.isFetching ? "Retrying…" : "Retry"}
					</button>
				) : null}
				{connected ? (
					<button type="button" onClick={() => setMulti(true)}>
						Multi-repo
					</button>
				) : null}
			</div>
			{making && installationUrl ? (
				<div className="project-picker-making" role="status">
					<p>
						{making.state === "away"
							? `Create ${making.name} on GitHub, then come back here.`
							: looking
								? `Looking for ${making.name}…`
								: `ytimesy can’t see ${making.name} yet. Choose it under Repository access on GitHub.`}
					</p>
					{looking ? null : (
						<div>
							{making.state === "missing" ? (
								<button
									type="button"
									data-primary
									onClick={() => openGithub(installationUrl)}
								>
									Choose on GitHub
								</button>
							) : null}
							<button type="button" onClick={() => void look(making)}>
								Check again
							</button>
							<button type="button" onClick={() => setMaking(null)}>
								Cancel
							</button>
						</div>
					)}
				</div>
			) : creating ? (
				<form
					className="project-picker-create"
					onSubmit={(event) => {
						event.preventDefault();
						if (!scratch) return;
						if (canCreate) create.mutate(scratch);
						else makeOnGithub(scratch);
					}}
				>
					<input
						type="text"
						placeholder="Project name"
						value={scratchName}
						onChange={(event) => setScratchName(event.target.value)}
						aria-label="New repository name"
					/>
					<button type="submit" disabled={!scratch || create.isPending}>
						{create.isPending
							? "Creating…"
							: canCreate
								? "Create"
								: "Create on GitHub"}
					</button>
					<button type="button" onClick={() => setCreating(false)}>
						Cancel
					</button>
				</form>
			) : null}
			{unconnected ? (
				<div className="project-picker-connect">
					<button
						type="button"
						disabled={connection.isPending}
						onClick={() => connection.mutate()}
					>
						<GithubMark size={15} />
						{connection.isPending ? "Opening GitHub…" : "Connect GitHub"}
					</button>
					<p>
						{githubRepositoryListMessage({
							query: "",
							loaded: false,
							unreachable: false,
							errorMessage: repositories.error?.message,
						})}
					</p>
				</div>
			) : (
				<>
					<label className="model-picker-search project-picker-search">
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
								size={12}
								data-spinning={repositories.isFetching || undefined}
							/>
						</button>
					</div>
					<div
						className="project-picker-list add-project-panel-list"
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
				</>
			)}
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
		</>
	);
}

function shownError(error: Error | null | undefined) {
	if (!error) return undefined;
	return isUnreachableRead(error) ? GITHUB_LIST_UNREACHABLE : error.message;
}
