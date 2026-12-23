import {
	queryOptions,
	type UseQueryOptions,
	useMutation,
	useQuery,
} from "@tanstack/react-query";
import { KeyRound, LoaderCircle } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { EnvironmentBuildView } from "#/domain/environment-build-progress";
import type { RepositorySetup } from "#/domain/environment-detection";
import type { EnvironmentModelRequest } from "#/domain/environment-model";
import { isLocalProjectId } from "#/domain/local-chat-reads";
import { firstBuildRunning } from "#/domain/project-setup-start";
import {
	workspacePrepareShowsStatus,
	workspacePrepareStalled,
} from "#/domain/project-workspace";
import { setupCard } from "#/domain/setup-card";
import { hubTopic } from "#/domain/user-hub";
import {
	pollUnlessPushed,
	useHubDelivery,
	useHubRead,
} from "../workspace/user-hub-store";
import {
	isUnreachableRead,
	requestJson,
	retryTransientRead,
	transientReadRetryDelay,
} from "./api";
import {
	EnvironmentBuildFailureDetail,
	EnvironmentBuildSteps,
	useEnvironmentProgress,
} from "./environment-build-progress";
import { GithubSetupLink } from "./github-setup-link";
import { GithubSetupStep } from "./github-setup-step";
import { SetupCard } from "./setup-card";

/** Projects with a message waiting for their environment (workspace-home.tsx). */
export const HeldForSetupContext = createContext<ReadonlySet<string>>(
	new Set(),
);

/**
 * The project's setup running in its own chat (setupIndicator), per
 * project: one line beside the person's composer, with a way to the chat.
 */
export const SetupIndicatorContext = createContext<{
	readonly projectId: string;
	readonly kind: "running" | "needs-you";
	readonly text: string;
	readonly action: string;
	/** Opens the setup chat; absent until it exists. */
	readonly onOpen?: () => void;
} | null>(null);

const SETUP_STEPS = {
	queued: "Starting",
	provisioning: "Starting the machine",
	cloning: "Cloning the repository",
	installing: "Installing dependencies",
} as const;

export interface WorkspaceView {
	id: string;
	projectId: string;
	status:
		| "queued"
		| "provisioning"
		| "cloning"
		| "installing"
		| "ready"
		| "failed";
	errorMessage: string | null;
	updatedAt: string;
	/** The newest build; a rebuild runs while the workspace stays ready. */
	build?: EnvironmentBuildView | null;
	/** What each repository's active setup is (detected, saved, nothing). */
	setup?: readonly RepositorySetup[] | null;
}

export type WorkspaceRetryMode = "retry" | "rebuild" | "plain";

/** Retry, rebuild or "Send anyway" (clone only) for a project's environment. */
export function retryWorkspace(input: {
	workspaceId: string;
	mode?: WorkspaceRetryMode;
	repairModel?: EnvironmentModelRequest;
}) {
	return requestJson<WorkspaceView>("/api/workspaces/retry", input);
}

/** Whether the status should be read again soon: setup or a rebuild is running. */
export function workspaceStatusIsLive(view: WorkspaceView | null | undefined) {
	if (!view) return false;
	return (
		(view.status !== "ready" && view.status !== "failed") ||
		view.build?.status === "running"
	);
}

/**
 * A project's environment status, kept current: while the user's hub
 * pushes, read again when the project's environment changes; otherwise
 * polled while a build runs.
 */
export function useLiveWorkspaceStatus(
	projectId: string,
	options: Pick<
		UseQueryOptions<WorkspaceView | null>,
		"retry" | "retryDelay"
	> = {},
) {
	const delivery = useHubDelivery();
	const workspace = useQuery({
		...workspaceStatusQuery(projectId),
		...options,
		refetchInterval: (query) =>
			workspaceStatusIsLive(query.state.data)
				? pollUnlessPushed(delivery, 3000)
				: false,
	});
	useHubRead(
		[hubTopic.workspace(projectId)],
		() => void workspace.refetch({ cancelRefetch: false }),
		{ enabled: Boolean(projectId) },
	);
	return workspace;
}

/** A project's environment status; read ahead of a project switch too. */
export function workspaceStatusQuery(projectId: string) {
	return queryOptions({
		queryKey: ["workspace", projectId],
		// A project of this computer has no cloud environment: nothing to ask the server.
		queryFn: () =>
			isLocalProjectId(projectId)
				? Promise.resolve(null)
				: requestJson<WorkspaceView | null>(
						`/api/workspaces?projectId=${projectId}`,
					),
	});
}

export function WorkspaceStatus({
	projectId,
	repairModel,
	repairModelLabel,
}: {
	projectId: string;
	repairModel?: EnvironmentModelRequest;
	repairModelLabel?: string;
}) {
	const held = useContext(HeldForSetupContext);
	const indicatorContext = useContext(SetupIndicatorContext);
	const indicator =
		indicatorContext?.projectId === projectId ? indicatorContext : null;
	const workspace = useLiveWorkspaceStatus(projectId, {
		retry: retryTransientRead,
		retryDelay: transientReadRetryDelay,
	});
	const prepare = useMutation({
		mutationFn: () =>
			requestJson<WorkspaceView>("/api/workspaces", { projectId }),
		onSuccess: () => void workspace.refetch(),
	});
	const retry = useMutation({
		mutationFn: retryWorkspace,
		onSuccess: () => void workspace.refetch(),
	});
	const current = workspace.data;
	const [detailsOpen, setDetailsOpen] = useState(false);
	const building =
		Boolean(current) &&
		current?.status !== "failed" &&
		(current?.status !== "ready" || current.build?.status === "running");
	const progress = useEnvironmentProgress(projectId, {
		enabled: detailsOpen && building,
	});
	const queuedMissing = useRef<string | null>(null);
	useEffect(() => {
		if (
			// A project of this computer never gets a cloud workspace.
			isLocalProjectId(projectId) ||
			queuedMissing.current === projectId ||
			workspace.isPending ||
			workspace.error ||
			current
		)
			return;
		queuedMissing.current = projectId;
		prepare.mutate();
	}, [current, prepare, projectId, workspace.error, workspace.isPending]);
	if (workspace.isPending) return null;
	if (workspace.error && isUnreachableRead(workspace.error))
		return (
			<p className="workspace-status">
				<span>Couldn't refresh the workspace.</span>
				<button
					type="button"
					disabled={workspace.isFetching}
					onClick={() => void workspace.refetch()}
				>
					{workspace.isFetching ? "Retrying…" : "Retry"}
				</button>
			</p>
		);
	if (workspace.error)
		return (
			<p className="workspace-status" role="alert">
				{workspace.error.message}{" "}
				<GithubSetupLink message={workspace.error.message} />
			</p>
		);
	if (!current) return null;
	// A held message shows the setup in the chat itself.
	if (held.has(projectId)) return null;
	// Polling while queued re-renders this, so the stall check advances with time.
	const stalled = workspacePrepareStalled(current, Date.now());
	const rebuilding =
		current.status === "ready" && current.build?.status === "running";
	// The setup runs in its own chat: one line here says so, the first
	// build's steps show in that chat.
	if (indicator && !stalled && current.status !== "failed")
		return (
			<p
				className="workspace-status setup-indicator"
				data-kind={indicator.kind}
				role="status"
			>
				{indicator.kind === "needs-you" ? (
					<KeyRound size={13} aria-hidden="true" />
				) : (
					<LoaderCircle
						size={13}
						className="workspace-status-spin"
						aria-hidden="true"
					/>
				)}
				<span>{indicator.text}</span>
				{indicator.onOpen ? (
					<button type="button" onClick={indicator.onOpen}>
						{indicator.action}
					</button>
				) : null}
			</p>
		);
	if (!stalled && firstBuildRunning(current)) return null;
	if (!stalled && (rebuilding || current.status !== "ready") && building)
		return (
			<div className="workspace-status-live">
				<button
					type="button"
					className="workspace-status workspace-status-progress"
					aria-expanded={detailsOpen}
					onClick={() => setDetailsOpen((open) => !open)}
				>
					<LoaderCircle size={13} className="workspace-status-spin" />
					<span>
						{rebuilding
							? "Updating the environment…"
							: `Setting up the project · ${SETUP_STEPS[current.status as keyof typeof SETUP_STEPS] ?? "Starting"}`}
					</span>
				</button>
				{detailsOpen ? (
					<div className="workspace-status-details">
						<EnvironmentBuildSteps steps={progress.data?.steps ?? []} />
					</div>
				) : null}
			</div>
		);
	if (!stalled && !workspacePrepareShowsStatus(current.status)) return null;
	const model = setupCard({
		status: current.status,
		errorMessage: current.errorMessage,
		build: current.build ?? null,
		stalled,
		retrying: retry.isPending,
	});
	const retrying = model.state === "retrying";
	const failure = current.build?.status === "failed" ? current.build : null;
	const repair = repairModel
		? [
				{
					label: `Repair with ${repairModelLabel || "selected model"}`,
					title:
						repairModel.harness === "api"
							? "API charges apply"
							: "Uses subscription usage",
					disabled: retry.isPending,
					onClick: () =>
						retry.mutate({
							workspaceId: current.id,
							repairModel: {
								...repairModel,
								allowApi: repairModel.harness === "api",
							},
						}),
				},
			]
		: [];
	return (
		<SetupCard
			model={model}
			{...(retrying
				? {}
				: {
						primary: {
							label: model.state === "needs-github" ? "Check again" : "Retry",
							disabled: retry.isPending,
							onClick: () => retry.mutate({ workspaceId: current.id }),
						},
						secondary: [
							...(stalled || model.state === "needs-github"
								? []
								: [
										{
											label: "Skip setup",
											title:
												"Chats start with the repository cloned; the agent installs what it needs",
											disabled: retry.isPending,
											onClick: () =>
												retry.mutate({
													workspaceId: current.id,
													mode: "plain",
												}),
										},
									]),
							...repair,
						],
					})}
			details={
				failure?.failure ? (
					<EnvironmentBuildFailureDetail
						failure={failure.failure}
						message={failure.errorMessage}
					/>
				) : null
			}
		>
			{model.state === "needs-github" && current.errorMessage ? (
				<GithubSetupStep message={current.errorMessage} />
			) : null}
			{model.state === "failed" && current.errorMessage ? (
				<GithubSetupLink message={current.errorMessage} />
			) : null}
			{retry.error ? (
				<p className="setup-card-error">{retry.error.message}</p>
			) : null}
		</SetupCard>
	);
}
