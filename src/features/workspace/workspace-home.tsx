import {
	type QueryClient,
	useMutation,
	useQueries,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
	LoaderCircle,
	Maximize2,
	Minimize2,
	Monitor,
	PanelRight,
} from "lucide-react";
import {
	type ContextType,
	lazy,
	type ReactNode,
	Suspense,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { settleActionAnswer } from "#/domain/action-answer";
import { connectedProviderId } from "#/domain/agent-connection";
import {
	backgroundPollMs,
	backgroundReadChatIds,
	backgroundRunsFromReadModel,
	backgroundRunsOfHeldChat,
} from "#/domain/agent-panel";
import type { AgentProviderId } from "#/domain/agent-provider";
import type { OpenedSessionView } from "#/domain/agent-sessions-view";
import { shouldPollSubagents } from "#/domain/agent-task";
import { chatCanvases } from "#/domain/canvas";
import {
	chatAddress,
	chatIdInAddress,
	pageInAddress,
	type WorkspacePage,
} from "#/domain/chat-address";
import { chatIsOnComputer } from "#/domain/chat-place-toggle";
import { chatIsRefreshing } from "#/domain/chat-refresh";
import {
	HELD_VIEW_FRESH_MS,
	heldViewConfirmation,
	liveChatTurnStatus,
	openedTurnStatus,
} from "#/domain/chat-switch-view";
import {
	type AgentTaskActivity,
	childTaskPublicItems,
	HELPER_FULL_READ_MS,
	knownHelperRevisions,
	mergeAgentTaskActivity,
	withOlderHelperPage,
} from "#/domain/child-task-activity";
import {
	addLivePreviews,
	type LivePreviewMessage,
	type LivePreviews,
	pendingLivePreviews,
	withLivePreviews,
} from "#/domain/claude-feed-preview";
import {
	readCloudConsentFlag,
	sendRunsInCloud,
	writeCloudConsentFlag,
} from "#/domain/cloud-use-consent";
import { withComputerProjects } from "#/domain/computer-sidebar";
import {
	NO_SAVED_DEFAULT_BRANCHES,
	type SavedDefaultBranches,
} from "#/domain/default-branch-cookie";
import { desktopBridge } from "#/domain/desktop-bridge";
import { desktopErrorView } from "#/domain/desktop-errors";
import {
	type FileClickOrigin,
	panelForFileClick,
} from "#/domain/edited-file-panel";
import {
	ENVIRONMENT_SETUP_PROMPT,
	isSetupChatTitle,
	setupRequestKeeping,
} from "#/domain/environment-setup";
import { CARRY_ON_TEXT, showFirstHello } from "#/domain/first-hello";
import { issueNumberFromChatTitle } from "#/domain/github-issues";
import {
	harnessLoginIsPending,
	RUNNING_TURN_POLL_MS,
	SUBAGENT_POLL_MS,
	sendAfterConnect,
	sendReplyOutcome,
} from "#/domain/harness-access";
import {
	CLOSED_INSPECTOR,
	inspectorPaneWidth,
	inspectorSplitRatio,
	type SavedInspector,
	savedInspectorCookie,
	workspaceNeedsSinglePane,
} from "#/domain/inspector-split";
import { adjacentChatId, titleWithShortcut } from "#/domain/keyboard-shortcuts";
import { listedChatTitle } from "#/domain/listed-chat-title";
import {
	chatKnownHere,
	isLocalProjectId,
	localChatHeldWhole,
	localNamedChatIds,
	localTurnStatus,
	withLocalChats,
	withLocalChatTitles,
	withLocalRunning,
} from "#/domain/local-chat-reads";
import { withWorktreeChanges } from "#/domain/local-file-edit";
import { useLocalFirstActive } from "#/domain/local-first-active";
import {
	type LocalTurnProgress,
	mergeLocalTurnItems,
	parseLocalTurnProgress,
	viewSettledByLocalTurn,
} from "#/domain/local-progress";
import { withLocalProjects } from "#/domain/local-projects";
import { parseLocalRouteId } from "#/domain/local-route";
import { rereadOnComputerStatus } from "#/domain/local-status-reread";
import { localThreadRows } from "#/domain/local-thread-list";
import type { MachineSizeId } from "#/domain/machine-size";
import { memoryHoldsLine } from "#/domain/memory-marker";
import {
	base64ByteLength,
	type IncomingAttachment,
	safeAttachmentName,
} from "#/domain/message-attachment";
import { newThreadInput } from "#/domain/mod-part-inputs";
import { cloudCopyEndsEarlier, projectAfterMove } from "#/domain/move-to-cloud";
import {
	PLACE_WITHOUT_ITS_MODEL,
	placeLacksItsModel,
} from "#/domain/new-chat-place";
import { openChatCookie } from "#/domain/open-chat-cookie";
import { customizePrefillFromSearch } from "#/domain/open-customize";
import {
	computerSaysTurnEnded,
	computerTurnStands,
	NEXT_MESSAGE_STARTS_MS,
	nextMessageStarts,
	reconcileOpenView,
} from "#/domain/open-view-reconcile";
import { persistentSend } from "#/domain/persistent-send";
import type { SavedPins } from "#/domain/pinned-chats-cookie";
import {
	projectSetupChat,
	setupComposerPlaceholder,
	setupIndicator,
	setupWorkspaceOf,
} from "#/domain/project-setup-start";
import {
	heldSendReleases,
	publicFailureMessage,
	sendWaitsForSetup,
	workspacePrepareStalled,
} from "#/domain/project-workspace";
import {
	type Project,
	projectDisplayName,
	type RepositoryChoice,
	repositoriesForProject,
	selectedProjectIdAfterDelete,
} from "#/domain/projects";
import { workspacePublicationBranch } from "#/domain/publication";
import {
	latestPullRequestHandoff,
	OPENING_PULL_REQUEST_TEXT,
} from "#/domain/pull-request-handoff-item";
import { sendAfterChatCreated } from "#/domain/send-after-chat-created";
import { composerSendBlock } from "#/domain/send-blocked";
import { createSendConfirmer } from "#/domain/send-confirmer";
import { createSendsInOrder, SendStoppedError } from "#/domain/sends-in-order";
import {
	composerSubmitTarget,
	fileChangesFromSessionItems,
	heldForSetupMessage,
	isTurnRunning,
	itemsWithProgress,
	lastAgentMessageText,
	lastUserMessageText,
	markedQueuedSend,
	messageDelivered,
	openChatForSend,
	type SendRecord,
	type SessionTurnStatus,
	sendsAccepted,
	sendsAfterView,
	sendsWaiting,
	sendWasQueued,
	sessionItemsQueuedWithUser,
	sessionTitleFromItems,
	sessionUsesFollowUpLayout,
	sessionViewAfterRecovery,
	sessionWithoutFailedSend,
	waitsOnComputer,
	withoutSendingMarks,
} from "#/domain/session-item";
import {
	HELD_DELIVERY_WATCH_MS,
	type LiveProgressMark,
	progressIsFresh,
	progressMatchesTurn,
	progressRevivesStoppedTurn,
	progressStreamWanted,
	SEND_TIMEOUT_MESSAGE,
	SEND_TIMEOUT_MS,
	type SessionProgress,
	sessionReadInterval,
	WAKE_WATCH_MS,
	withinTimeout,
} from "#/domain/session-progress";
import type { SidebarPullRequest } from "#/domain/sidebar-chat-status";
import {
	backgroundTurnPollChatIds,
	chatOpenedWithProject,
	chatsToReadAhead,
	chatWaitingOn,
	composerBusyForOpenChat,
	listedChatHarnessId,
	listedChatModelId,
	listedChatTurnStatus,
	openedChatHarness,
	projectsLatestChatsToReadAhead,
	SIDEBAR_PINNED_STORAGE_KEY,
	type SidebarChat,
	selectedChatIdAfterDelete,
	sessionViewAppliesToOpenChat,
	sessionViewHeldWhileCreatingChat,
	sessionViewUpdateIsCurrent,
	sessionWithoutOpenChat,
	sidebarChatIsRunning,
	sidebarPinnedStorageValue,
	unsentSendReturnsHere,
	visibleSidebarChats,
	withBusyChat,
	withChatHeldForSetup,
	withChatSent,
	withChatTurnStatus,
	withoutBusyChat,
} from "#/domain/sidebar-chats";
import {
	type ListedPullRequest,
	mergeAnswerPending,
	pullRequestPanelRepository,
	pullRequestsAcrossRepositories,
	savedListedPullRequest,
	sidebarChatPrMarkForWorkspace,
} from "#/domain/sidebar-pr";
import {
	NO_SAVED_SIDEBAR_PRS,
	nextSavedSidebarPrs,
	type SavedSidebarPrs,
	savedSidebarPr,
	savedSidebarPrsCookie,
	savedSidebarPrsFromCookies,
	savedSidebarPrsValue,
} from "#/domain/sidebar-pr-cookie";
import { threadDirectory, threadLabel } from "#/domain/thread-label";
import {
	progressPage,
	snapshotLeavesGap,
	withEarlierPages,
	withOlderPage,
	withoutDistantPages,
} from "#/domain/transcript-page";
import { sessionStoppedByUser } from "#/domain/turn-end";
import { turnPhaseOf } from "#/domain/turn-phase";
import { displayTurnStatus } from "#/domain/turn-saving";
import type { HubStateMessage } from "#/domain/user-hub";
import {
	machineLongAsleep,
	WAKE_ON_OPEN_AFTER_MS,
	wakesOnOpen,
} from "#/domain/wake-on-open";
import { replyStartedAfter } from "#/domain/web-vitals";
import { connectedRepositories, waitingCount } from "#/domain/work-items";
import {
	desktopInspectorShouldStart,
	desktopSidebarShouldOpen,
	desktopStreakFollowed,
	desktopUseStreakId,
	type WorkspaceDesktop,
} from "#/domain/workspace-desktop";
import {
	type SettingsSection,
	settingsSectionFromSearch,
} from "#/domain/workspace-settings";
import { openChatIsSuperAgent } from "#/domain/y-squared";
import { captureAnalytics } from "#/features/analytics/client";
import {
	finishInteraction,
	interactionTag,
	startInteraction,
} from "#/features/analytics/web-vitals";
import {
	chatViewMounted,
	createBlankChatWatch,
} from "#/features/app/blank-chat-watch";
import { diagnosticSwitchOn } from "#/features/app/diagnostic-switches";
import {
	chatKindOf,
	noteUiAction,
	reportBlankChat,
} from "#/features/app/renderer-diagnostics";
import { chooseChatFolderAgain } from "#/features/local-devices/chat-folder-recovery";
import {
	chatPlacementKey,
	useChatPlacement,
} from "#/features/local-devices/local-chat-place";
import { useComputerSidebar } from "#/features/local-devices/use-computer-sidebar";
import {
	useComputers,
	useLocalOnlyComputers,
} from "#/features/local-devices/use-computers";
import { useLocalChats } from "#/features/local-devices/use-local-chats";
import {
	LOCAL_PROJECTS_KEY,
	useLocalProjects,
} from "#/features/local-devices/use-local-projects";
import { SavedDefaultBranchesContext } from "#/features/sessions/base-branch-picker";
import {
	computerHelperTasks,
	readLocalHelperTasks,
} from "#/features/sessions/local-helper-read";
import { applySuperAgentChange } from "#/features/super-agents/super-agent-editor";
import { BUILD_ID } from "#/lib/build-id";
import type { PublicCodexSession } from "#/server/services/codex-workspace-session";
import { browserReturns } from "../app/browser-returns";
import {
	readSavedChoices,
	showSidebarOpen,
	useFirstPaint,
	useTypedBeforeHydration,
} from "../app/first-paint";
import {
	CommandPalette,
	type CommandPaletteItem,
	ShortcutHelpDialog,
	sidebarChatIdsInOrder,
	useGlobalShortcuts,
	useShortcutHint,
} from "../app/keyboard-shortcuts";
import { closeOnPageHide, usePageRestores } from "../app/page-lifecycle";
import { authClient } from "../auth/client";
import type { CanvasFocus } from "../canvas/canvas-open-context";
import { useImportFinishAlert } from "../local-import/use-import-finish-alert";
import { useSessionSyncNudges } from "../local-import/use-session-sync";
import { markAgentTurn } from "../mods/agent-turn-hook";
import { useCustomizationBridge } from "../mods/customization-flag";
import { lastTurnUsage, modChatView } from "../mods/mod-chat-view";
import {
	ModFullPage,
	modFullPage,
	useOpenModPage,
} from "../mods/mod-full-page";
import { modRuntime } from "../mods/mod-host";
import { modPage } from "../mods/mod-page";
import { ModPart } from "../mods/mod-parts";
import { modThreadsOf, useModPaletteItems } from "../mods/mod-small-slots";
import { modThreads } from "../mods/mod-surface-services";
import { noteFirstAnswer } from "../onboarding/first-answer";
import { FirstHello, FirstProjectNote } from "../onboarding/first-hello";
import {
	connectionLost,
	requestJson,
	retryTransientRead,
} from "../projects/api";
import {
	environmentProgressQuery,
	HeldForSetupMessage,
} from "../projects/environment-build-progress";
import { useProjectForFolder } from "../projects/open-folder";
import { deleteOwnedProject } from "../projects/project.fn";
import { noteChatOpened, noteMessageSent } from "../projects/still-here";
import {
	HeldForSetupContext,
	retryWorkspace,
	SetupIndicatorContext,
	type WorkspaceRetryMode,
	workspaceStatusQuery,
} from "../projects/workspace-status";
import {
	OPEN_REFERENCE_EVENT,
	type OpenReferenceDetail,
	ReferenceContext,
	type ReferenceContextValue,
} from "../sessions/agent-reference-chips";
import {
	pullRequestReference,
	referenceKey,
} from "../sessions/agent-references";
import {
	deleteProjectAgentSession,
	getOlderHelperItems,
	listProjectAgentSessions,
	listProjectAgentTasks,
	prewarmProjectAgentSession,
	startProjectAgentSession,
} from "../sessions/agent-session.fn";
import { sentPasteFields } from "../sessions/attachment-tile";
import { readBackgroundCommandsFn } from "../sessions/background-commands.fn";
import { chatCacheFor, clearChatCache } from "../sessions/chat-cache";
import { chatListRetry } from "../sessions/chat-list-retry";
import { ChatRefreshingContext } from "../sessions/chat-refreshing";
import { chatSideKeys } from "../sessions/chat-side-queries";
import {
	connectCodexSession,
	getCodexSession,
	type OpenChatView,
	pollCodexLogin,
	releaseQueuedSessionMessage,
	removeQueuedSessionMessage,
	sendCodexSessionTask,
	stopCodexSessionTurn,
	updateQueuedSessionMessage,
} from "../sessions/codex-session.fn";
import { GuardedSessionLauncher } from "../sessions/guarded-session-launcher";
import { MODEL_PICKER_ID } from "../sessions/harness-picker";
import {
	LOCAL_ENTRIES_CHANGED,
	localChatTitles,
	useLocalChatEntries,
	useNoteLocalChatProjects,
} from "../sessions/local-titles";
import {
	mcpSignInResult,
	takeMcpSignInReturn,
} from "../sessions/mcp-sign-in-return";
import type { MemoryMarkerActions } from "../sessions/memory-markers";
import {
	type ComposerSpeed,
	preferredSessionModelId,
	sessionModelsFromListed,
} from "../sessions/model-capabilities";
import { noteLocalSuggestion } from "../sessions/next-suggestion-client";
import {
	OPEN_CUSTOMIZE_EVENT,
	type OpenCustomizeDetail,
} from "../sessions/open-customize-card";
import { referenceKindQuery } from "../sessions/reference-kind";
import { createSessionDeltaReader } from "../sessions/session-delta-reader";
import {
	COMPOSER_INPUT_ID,
	type ComposerSendResult,
	SideChat,
} from "../sessions/session-launcher";
import { sessionReconciliationQuery } from "../sessions/session-reconciliation";
import {
	archiveLocalChat,
	COMPUTER_CHAT_NOTED,
	changeQueuedOnComputer,
	chatMovedToCloud,
	computerChatDeviceId,
	computerTurn,
	endReadyOnComputer,
	isLiveComputer,
	liveChatBusy,
	needsLiveRead,
	noteLocalTurn,
	onComputerChat,
	readComputerHelpers,
	readLocalChatEntries,
	readLocalChatPage,
	readOlderSessionItems,
	readSession,
	readSessionDelta,
	removeQueuedOnThisComputer,
	renameLocalChat,
	sendOnThisComputerOrServer,
	serverOnlySendReason,
	startChatOnLiveComputer,
	stopLocalOnlyTurn,
} from "../sessions/session-source";
import { rememberView } from "../sessions/session-view-cache";
import { useStableCallback } from "../sessions/stable-callbacks";
import { useChatWaits } from "../sessions/use-chat-waits";
import { ChatHeaderTitle } from "./chat-header-title";
import {
	getWorkspaceDesktop,
	prepareWorkspaceDesktopFn,
	startWorkspaceDesktopFn,
} from "./desktop.fn";
import { environmentQueryKey } from "./environment-query-key";
import {
	readWorkspaceChangesFn,
	resumeWorkspaceMachineFn,
} from "./explorer.fn";
import {
	changesReadMark,
	gitChangesPolling,
	STREAMED_CHANGES_READ_MS,
} from "./git-changes-polling";
import {
	followListChanges,
	openChatReadOn,
	sidebarRevalidateInterval,
} from "./live-freshness";
import { openLiveProgress } from "./live-progress-connection";
import { type LocalChatFiles, localChangesQuery } from "./local-chat-files";
import { resizeThreadMachineFn } from "./machine-size.fn";
import { readMemoryFn, undoMemoryLineFn } from "./memory.fn";
import {
	DEFAULT_MEMORY_VIEW,
	type MemoryView,
	prefetchMemoryPage,
	readSavedMemoryView,
} from "./memory-page";
import {
	FOCUS_SIDEBAR_SEARCH_EVENT,
	ProjectSidebar,
	type SidebarAccount,
} from "./project-sidebar";
import {
	listedPullRequestSummary,
	prefetchPullRequestDetail,
} from "./pull-request-detail-query";
import type { PullRequestChat } from "./pull-request-marks";
import { referenceClick } from "./reference-click";
import { referenceRepository } from "./reference-repository";
import { chatRemoval, projectRemoval } from "./sidebar-removals";
import { readCloudConsentFn } from "./training-consent.fn";
import { UsageWarningBanner } from "./usage-warning-banner";
import { useChatHarness } from "./use-chat-harness";
import { useCompactLayout } from "./use-compact-layout";
import {
	askForFinishNotifications,
	useTurnFinishAlerts,
} from "./use-turn-finish-alerts";
import {
	backgroundTurnPollIntervalMs,
	hubReadsToMake,
	openUserHub,
} from "./user-hub-connection";
import {
	agentPanelHubTopics,
	backgroundCommandHubTopics,
	hubDelivery,
	hubReadDelayMs,
	pollUnlessPushed,
	refetchOnFocusUnlessPushed,
	useHubConnection,
	useHubRead,
	userHubStore,
} from "./user-hub-store";
import type { ChatPlace } from "./where-it-runs-card";
import { workItemsTarget } from "./work-items-focus";
import type { WorkItemsFocus, WorkItemsKind } from "./work-items-page";
import {
	issuesKey,
	issuesRequest,
	pullRequestsKey,
	pullRequestsRequest,
} from "./work-items-queries";
import {
	type InspectorView,
	preloadInspectorPanels,
	type ShownReference,
	type ToolsView,
	WorkspaceInspector,
} from "./workspace-inspector";
import { WorkspaceOverview } from "./workspace-overview";
import { WorkspacePanes } from "./workspace-panes";
import { preloadWorkspaceTools } from "./workspace-tools-preload";
import { YOverview } from "./y-overview";
import { YSquaredEmptyState } from "./y-squared-empty-state";
import { YSquaredMark } from "./y-squared-mark";

/** One composer send, from the click until the server accepts or refuses it. */
type PendingSend = {
	readonly epoch: number;
	readonly scope: {
		readonly projectId?: string;
		readonly harnessId: AgentProviderId;
		readonly sessionId?: string;
	};
	readonly chatId: string | undefined;
	readonly startsNewChat: boolean;
	readonly previousTurnStatus: SessionTurnStatus;
	readonly messageId: string;
	readonly text: string;
	readonly modelId: string;
	readonly variant?: string;
	readonly speed?: ComposerSpeed;
	readonly alternateContext?: boolean;
	readonly approvesPlan?: boolean;
	/** Continue on the fallback route the user approved after an outage. */
	readonly continueOn?: string;
	readonly attachments?: readonly IncomingAttachment[];
	/** The branch a new chat starts from, when the person picked one. */
	readonly baseBranch?: string;
	/** A new chat's machine size, when the person picked one. */
	readonly machineSize?: MachineSizeId;
	/** A new local chat: the computer and the folder it works in. */
	readonly localPlace?: {
		readonly deviceId: string;
		readonly folder: string;
		/** A chat only this computer holds, on its first message: the folder's project it joins. */
		readonly projectId?: string;
	};
	/** Sent in the chat project setup opened: it becomes a setup chat. */
	readonly environmentSetup?: boolean;
	/**
	 * Sent while the project's environment is not ready: the server holds it
	 * in the chat (persisted) and sends it once the environment is ready.
	 */
	readonly heldForSetup?: boolean;
	/** The message waits for the connection: the composer keeps its text safe. */
	readonly onWaiting?: () => void;
	/** Tells the composer whether the message went out; if not it restores the draft. */
	readonly settle: (result: ComposerSendResult) => void;
};

/** How long after the open chat shows the project's other chats are read ahead. */
/** The Pull requests and Issues pages load when first opened (the sidebar reads them ahead on hover). */
const WorkItemsPage = lazy(() =>
	import("./work-items-page").then((module) => ({
		default: module.WorkItemsPage,
	})),
);

/**
 * Settings is an overlay that renders nothing while closed, so its code is not
 * part of the first load: it is fetched when the page is idle (or when Settings
 * is asked for first) and mounted then.
 */
const loadProjectSettings = () => import("./project-settings");
const ProjectSettings = lazy(() =>
	loadProjectSettings().then((module) => ({ default: module.ProjectSettings })),
);

/**
 * The desktop app's fallback before a first cloud send for an account that
 * never answered the cloud question (the same card as onboarding, cloud part
 * only). Fetched only when it is needed.
 */
const CloudConsentDialog = lazy(() =>
	import("./desktop-privacy-prompts").then((module) => ({
		default: module.CloudConsentDialog,
	})),
);

/**
 * The Memory page (blocks, files, graph, dreams) is fetched when the page has
 * settled or the sidebar entry is hovered, and mounted when opened.
 */
const loadMemoryPageView = () => import("./memory-page-view");
const MemoryPage = lazy(() =>
	loadMemoryPageView().then((module) => ({ default: module.MemoryPage })),
);

const READ_AHEAD_DELAY_MS = 800;
/** How long after the open chat shows the other projects' latest chats are read ahead. */
const PROJECTS_READ_AHEAD_DELAY_MS = 1_500;

/** A project's environment status, read before a switch shows it (at most every 30 s). */
function readAheadProjectStatus(queryClient: QueryClient, projectId: string) {
	void queryClient.prefetchQuery({
		...workspaceStatusQuery(projectId),
		staleTime: 30_000,
	});
}

/** How long after the inspector opens (or the chat changes) Files reads ahead. */
const FILES_READ_AHEAD_MS = 100;

/** A chat's machine is asked to wake at most this often from hovering its tools. */
const MACHINE_RESUME_INTERVAL_MS = 60_000;

/** When the Memory page and workspace tools load in the background. */
const PAGE_SETTLED_PREFETCH_MS = 2_500;

/** How often the page asks a store just opened, but busy, for its chats (250 ms apart). */
const STORE_LIST_TRIES = 40;

/** How long after a failed read of older turns the next one may start. */
const OLDER_RETRY_MS = 3_000;

/** When to read a completed chat again for the save hook's marker. */
const MEMORY_SAVE_RECHECK_MS = [20_000, 45_000];

/** Drops a handled link parameter from the address bar. */
function withoutSearchParam(name: string) {
	const here = new URL(window.location.href);
	here.searchParams.delete(name);
	window.history.replaceState(
		window.history.state,
		"",
		`${here.pathname}${here.search}${here.hash}`,
	);
}

/** Re-reads of a PR list while GitHub has not said whether an open PR can merge. */
const MERGE_ANSWER_READS = 5;
const MERGE_ANSWER_POLL_MS = 3_000;

/** The contexts the workspace shell provides below it (one component, so the page's JSX keeps its depth). */
function WorkspaceContexts({
	setup,
	reference,
	children,
}: {
	setup: ContextType<typeof SetupIndicatorContext>;
	reference: ReferenceContextValue;
	children: ReactNode;
}) {
	return (
		<SetupIndicatorContext.Provider value={setup}>
			<ReferenceContext.Provider value={reference}>
				{children}
			</ReferenceContext.Provider>
		</SetupIndicatorContext.Provider>
	);
}

/** The view with another's word on sending: the account's sign-in, its models and the send permission. */
function withSendFields(
	view: PublicCodexSession,
	from: PublicCodexSession,
): PublicCodexSession {
	return {
		...view,
		connection: from.connection,
		models: from.models,
		blockedListedModelIds: from.blockedListedModelIds,
		canSend: from.canSend,
		sendBlockers: from.sendBlockers,
	};
}

/** How long after a taken Send now a read of the chat may still be from before it. */
const PRESS_SETTLES_MS = 10_000;

export function WorkspaceHome({
	initialPage,
	initialSession,
	initialProjects,
	initialChats,
	initialProjectChats,
	initialChatView,
	account,
	userId,
	renderedAtMs,
	userHub = false,
	savedInspector = CLOSED_INSPECTOR,
	savedPullRequests = NO_SAVED_SIDEBAR_PRS,
	savedDefaultBranches = NO_SAVED_DEFAULT_BRANCHES,
	savedPins,
}: {
	/** The full page the address opens (`/issues`, `/pull-requests`, `/memory`), in place of the chat. */
	initialPage?: WorkspacePage;
	initialSession: PublicCodexSession;
	/** The chat the page opens (a linked chat, else the latest), read with
	 * the page: it renders open. */
	initialChatView?: OpenChatView;
	/** The signed-in user, for the sidebar's account button. */
	account?: SidebarAccount;
	/** The signed-in user: the browser's chat cache is theirs alone. */
	userId?: string;
	/** When the server rendered the page: relative times hydrate from it. */
	renderedAtMs?: number;
	/** The server offers this user's hub socket (YTIMESY_USER_HUB_USERS). */
	userHub?: boolean;
	/** The right panel as this browser left it (a cookie the server reads). */
	savedInspector?: SavedInspector;
	/** The sidebar's PR icons as this browser last read them (a cookie the server reads). */
	savedPullRequests?: SavedSidebarPrs;
	/** Repositories' default branches as this browser last read them. */
	savedDefaultBranches?: SavedDefaultBranches;
	/** The threads this browser may have pinned (a cookie the server reads). */
	savedPins?: SavedPins;
	initialProjects?: Project[];
	/** The open project's chats (a linked chat's project, else the first),
	 * read with the page. */
	initialChats?: {
		readonly projectId: string;
		readonly chats: readonly SidebarChat[];
	};
	/** The other projects' chats, read with the page: the sidebar orders
	 * its projects and the Recent list by them from the first paint. */
	initialProjectChats?: readonly {
		readonly projectId: string;
		readonly chats: readonly SidebarChat[];
	}[];
}) {
	const firstPaint = useFirstPaint();
	const compact = useCompactLayout(firstPaint.choices.compact);
	// The server lays out a desktop; until hydrated, CSS media queries do the phone layout.
	const layoutCompact = firstPaint.hydrated && compact;
	const workspaceMainRef = useRef<HTMLElement | null>(null);
	// The main area as an element in state, so the width watch follows it if the
	// element is ever replaced: an observer left on a dropped element kept the
	// right panel stuck full width (single pane) on a wide window.
	const [workspaceMain, setWorkspaceMain] = useState<HTMLElement | null>(null);
	const setWorkspaceMainElement = useCallback((element: HTMLElement | null) => {
		workspaceMainRef.current = element;
		setWorkspaceMain(element);
	}, []);
	const [inspectorCompact, setInspectorCompact] = useState(false);
	const [inspectorExpanded, setInspectorExpanded] = useState(false);
	useEffect(() => {
		if (!workspaceMain) return;
		const observer = new ResizeObserver(([entry]) => {
			if (entry)
				setInspectorCompact(workspaceNeedsSinglePane(entry.contentRect.width));
		});
		observer.observe(workspaceMain);
		return () => observer.disconnect();
	}, [workspaceMain]);
	const singlePane = layoutCompact || inspectorCompact || inspectorExpanded;
	// macOS desktop: the empty top bar moves the window (loaded after hydration).
	useEffect(() => {
		const bridge = desktopBridge();
		if (!bridge?.startWindowDrag) return;
		let stop: (() => void) | undefined;
		let cancelled = false;
		void import("#/features/app/window-drag").then(({ installWindowDrag }) => {
			if (!cancelled) stop = installWindowDrag(document, bridge);
		});
		return () => {
			cancelled = true;
			stop?.();
		};
	}, []);
	const queryClient = useQueryClient();
	/** Chats opened before, kept in the browser; never part of the server's page. */
	const chatCache = useMemo(
		() => (userId ? chatCacheFor(userId) : null),
		[userId],
	);
	useEffect(() => {
		if (!chatCache) return;
		const flush = () => void chatCache.flush();
		window.addEventListener("pagehide", flush);
		return () => window.removeEventListener("pagehide", flush);
	}, [chatCache]);
	useState(() => {
		const key = ["agent-sessions", initialChats?.projectId];
		if (initialChats && !queryClient.getQueryData(key))
			queryClient.setQueryData(key, initialChats.chats);
		for (const group of initialProjectChats ?? []) {
			const projectKey = ["agent-sessions", group.projectId];
			if (!queryClient.getQueryData(projectKey))
				queryClient.setQueryData(projectKey, group.chats);
		}
		// The open chat's helper lines and recovery rows,
		// read with it: they render on the server, not in after the page loads.
		const side = initialChatView?.side;
		const projectId = initialChats?.projectId;
		const sessionId = initialChatView?.agentSessionId ?? undefined;
		if (!side || !projectId || !sessionId) return;
		const seed = (key: readonly unknown[], data: unknown) => {
			if (data !== undefined && !queryClient.getQueryData(key))
				queryClient.setQueryData(key, data);
		};
		const { turnStatus, items } = initialChatView;
		seed(chatSideKeys.tasks(projectId, sessionId), side.tasks);
		if (side.tasks)
			seed(
				chatSideKeys.background(
					sessionId,
					backgroundReadChatIds(sessionId, side.tasks),
				),
				side.background,
			);
		seed(chatSideKeys.wakes(sessionId, false), side.wakes);
		seed(
			chatSideKeys.recoveryPoints(
				projectId,
				sessionId,
				items.length,
				turnStatus,
			),
			side.recoveryPoints,
		);
	});
	// While the hub pushes list changes, the catch-all re-read is rare.
	const sidebarRevalidateMs = sidebarRevalidateInterval(
		hubDelivery(useHubConnection()),
	);
	// A local-only user in a browser: their computers' chats are listed live (the sidebar's Computers section).
	const localOnlyComputers = useLocalOnlyComputers(!desktopBridge()?.local);
	const computersLive =
		!desktopBridge()?.local &&
		Boolean(
			localOnlyComputers.data?.enabled && localOnlyComputers.data.localOnly,
		);
	// Their computers' chats as the same thread rows the app on each computer shows.
	const computerSidebar = useComputerSidebar(
		computersLive ? localOnlyComputers.data : null,
	);
	// This computer's own projects (local-only mode), and in a browser those of
	// the person's computers: none anywhere else.
	const localProjects = useLocalProjects();
	const withThisComputer = useCallback(
		(list: Project[]) => [
			...withComputerProjects(
				withLocalProjects(list, localProjects),
				computerSidebar.projects,
			),
		],
		[localProjects, computerSidebar.projects],
	);
	const projects = useQuery({
		queryKey: ["projects"],
		queryFn: () => requestJson<Project[]>("/api/projects"),
		select: withThisComputer,
		initialData: initialProjects,
		// Catch-all: a project added elsewhere has no hub signal, so a visible
		// tab re-reads the list now and then (and on focus).
		refetchInterval: diagnosticSwitchOn("nolive") ? false : sidebarRevalidateMs,
		refetchOnWindowFocus: refetchOnFocusUnlessPushed,
		retry: retryTransientRead,
		retryDelay: (attempt) => Math.min(500 * 2 ** attempt, 2000),
	});
	// The project the server opened: a linked chat's, else the first.
	const [selectedProjectId, setSelectedProjectId] = useState(
		initialChats?.projectId,
	);
	const selectedProject =
		projects.data?.find((project) => project.id === selectedProjectId) ??
		projects.data?.[0];
	// Text typed before hydration stays where it was typed: in the chat the
	// server rendered, or in a new chat that the latest chat does not open over.
	const typedBeforeHydration = useTypedBeforeHydration(COMPOSER_INPUT_ID);
	const openAtLoad = initialChatView?.agentSessionId
		? { id: initialChatView.agentSessionId, view: initialChatView }
		: undefined;
	const [selectedSessionId, setSelectedSessionId] = useState(openAtLoad?.id);
	const [session, setSession] = useState(openAtLoad?.view ?? initialSession);
	const [recoveryDraft, setRecoveryDraft] = useState<{
		id: string;
		prompt: string;
	} | null>(null);
	const currentSessionRef = useRef(session);
	currentSessionRef.current = session;
	// Every repository of the project: the agent may open a PR in any of them.
	const projectRepositories = selectedProject
		? repositoriesForProject(selectedProject)
		: [];
	const repositoryPullRequests = useQueries({
		queries: projectRepositories.map((repository) => ({
			queryKey: [
				"github",
				"pull-requests",
				repository.installationId,
				repository.repositoryId,
			],
			queryFn: () =>
				requestJson<{ pullRequests: ListedPullRequest[] }>(
					`/api/github/pull-requests?installationId=${repository.installationId}&repositoryId=${repository.repositoryId}`,
				),
			enabled: Boolean(repository.installationId && repository.repositoryId),
			// GitHub works out whether an open PR can merge after the first
			// read; until it has, ask again soon instead of on the next refresh.
			refetchInterval: (query: {
				state: {
					data?: { pullRequests: ListedPullRequest[] };
					dataUpdateCount: number;
				};
			}) =>
				query.state.dataUpdateCount < MERGE_ANSWER_READS &&
				query.state.data?.pullRequests.some(mergeAnswerPending)
					? MERGE_ANSWER_POLL_MS
					: false,
		})),
	});
	const refetchPullRequests = useCallback(
		() =>
			queryClient.invalidateQueries({
				queryKey: ["github", "pull-requests"],
			}),
		[queryClient],
	);
	const chats = useQuery({
		queryKey: ["agent-sessions", selectedProject?.id],
		queryFn: () =>
			listProjectAgentSessions({
				data: { projectId: selectedProject?.id },
			}),
		enabled:
			Boolean(selectedProject?.id) && !isLocalProjectId(selectedProject?.id),
		// The sidebar reads every project's list (below); switching to a
		// project does not read its list again within that window.
		staleTime: 30_000,
		refetchInterval: diagnosticSwitchOn("nolive") ? false : sidebarRevalidateMs,
		refetchOnWindowFocus: refetchOnFocusUnlessPushed,
		...chatListRetry,
	});
	const { refetch: refetchServerChats } = chats;
	const openProjectOnComputer = useRef(false);
	openProjectOnComputer.current = isLocalProjectId(selectedProject?.id);
	/** Reads the open project's list again (a computer's project has none: refetch ignores `enabled`). */
	const refetchChats = useCallback(async () => {
		if (!openProjectOnComputer.current) await refetchServerChats();
	}, [refetchServerChats]);
	// Every project's chats, for the sidebar's Recent list and project order;
	// the open project's list shares its cache entry with the query above.
	const projectChatLists = useQueries({
		queries: (projects.data ?? []).map((project) => ({
			queryKey: ["agent-sessions", project.id],
			queryFn: () =>
				listProjectAgentSessions({ data: { projectId: project.id } }),
			// A project of this computer has no server list to read.
			enabled: !isLocalProjectId(project.id),
			staleTime: 30_000,
			refetchInterval: diagnosticSwitchOn("nolive")
				? false
				: sidebarRevalidateMs,
			refetchOnWindowFocus: refetchOnFocusUnlessPushed,
			...chatListRetry,
		})),
	});
	// This computer's own chat list (desktop app with the local store), read
	// after the server's first paint: its titles show where the server holds a
	// neutral label, and its chats of a project show where the server's list
	// does not have them (out of reach, or behind).
	const localEntries = useLocalChatEntries();
	const localEntriesRef = useRef(localEntries);
	localEntriesRef.current = localEntries;
	/** Chats that moved to the cloud and got a message from this page since: the cloud's copy is the one to show. */
	const sentAfterMove = useRef(new Set<string>());
	const localChatTitleMap = useMemo(
		() => localChatTitles(localEntries),
		[localEntries],
	);
	const localNamedIds = useMemo(
		() => localNamedChatIds(localEntries),
		[localEntries],
	);
	// The chats this computer holds whole: the ones it can rename.
	const localHeldChatIds = useMemo(
		() =>
			new Set(
				(localEntries ?? [])
					.filter((entry) => entry.complete && !entry.movedToCloud)
					.map((entry) => entry.id),
			),
		[localEntries],
	);
	// This computer's chats with no project: the sidebar's one local list.
	const localRows = useMemo(
		() => (localEntries ? localThreadRows(localEntries) : []),
		[localEntries],
	);
	const projectChats = (projects.data ?? []).map((project, index) => ({
		project,
		// A project of one of the person's computers (a browser): its chats as that computer lists them.
		chats:
			computerSidebar.chats.get(project.id) ??
			withLocalChatTitles(
				withLocalChats(
					withLocalRunning(projectChatLists[index]?.data ?? [], localEntries),
					// Only while the server's list cannot be read: when it answers, it decides
					// which chats exist (an archived or deleted chat must not come back).
					// A project of this computer has no server list: this computer's chats are all of it.
					(projectChatLists[index]?.isError || isLocalProjectId(project.id)) &&
						localEntries
						? localEntries
						: null,
					project.id,
				),
				localChatTitleMap,
				localNamedIds,
			),
	}));
	useNoteLocalChatProjects(
		(projects.data ?? []).map((project, index) => ({
			projectId: project.id,
			chatIds: (projectChatLists[index]?.data ?? []).map((chat) => chat.id),
		})),
	);
	// How many chats the user has in all: starter prompts are for a new user only.
	const allChatListsLoaded =
		projects.data !== undefined &&
		projectChatLists.every((list) => list.data !== undefined);
	/** Without what is there before anyone writes: a Super agent, a setup chat, an empty new chat. */
	const personalChatCount = projectChats.reduce(
		(sum, group) =>
			sum +
			group.chats.filter(
				(chat) =>
					chat.role !== "y2" && !chat.unused && !isSetupChatTitle(chat.title),
			).length,
		0,
	);
	// Every repository connected to a project: the Pull requests and Issues pages
	// list these, and the sidebar badge counts what waits on the user in them.
	const workRepositories = useMemo(
		() => connectedRepositories(projects.data ?? []),
		[projects.data],
	);
	const workPullRequests = useQueries({
		queries: workRepositories.map((repository) => ({
			queryKey: pullRequestsKey(repository.repositoryId, "open"),
			queryFn: () => pullRequestsRequest(repository, "open"),
			staleTime: 60_000,
			// The sidebar's waiting-on-you counts: a visible tab refreshes them
			// every 5 min (and on focus); an idle tab costs 2 requests per 5 min.
			// Nothing pushes GitHub changes, so a return to the tab reads them
			// (once older than staleTime) even while the user hub pushes.
			refetchOnWindowFocus: true,
			refetchInterval: 300_000,
		})),
	});
	const workIssues = useQueries({
		queries: workRepositories.map((repository) => ({
			queryKey: issuesKey(repository.repositoryId, "open"),
			queryFn: () => issuesRequest(repository, "open"),
			staleTime: 60_000,
			// The sidebar's waiting-on-you counts: a visible tab refreshes them
			// every 5 min (and on focus); an idle tab costs 2 requests per 5 min.
			// Nothing pushes GitHub changes, so a return to the tab reads them
			// (once older than staleTime) even while the user hub pushes.
			refetchOnWindowFocus: true,
			refetchInterval: 300_000,
		})),
	});
	const waitingOnYou = {
		pullRequests: waitingCount(
			workPullRequests.map((query) => query.data?.pullRequests),
		),
		issues: waitingCount(workIssues.map((query) => query.data?.issues)),
	};
	// Chats the server no longer lists (deleted elsewhere) leave the browser's cache.
	const listedChatIds = JSON.stringify(
		projectChats.flatMap(({ project }, index) =>
			projectChatLists[index]?.isSuccess
				? [[project.id, projectChats[index]?.chats.map((chat) => chat.id)]]
				: [],
		),
	);
	useEffect(() => {
		if (!chatCache) return;
		const listed = JSON.parse(listedChatIds) as [string, string[]][];
		for (const [projectId, chatIds] of listed)
			void chatCache.keepOnly(projectId, chatIds);
	}, [chatCache, listedChatIds]);
	/** The full-page Memory view from the left sidebar, in place of the chat. */
	const [memoryPageOpen, setMemoryPageOpen] = useState(
		initialPage === "memory",
	);
	/** The full-page Pull requests or Issues view from the left sidebar, in place of the chat. */
	const [workPage, setWorkPage] = useState<WorkItemsKind | null>(
		initialPage === "issues" || initialPage === "pull-requests"
			? initialPage
			: null,
	);
	/** The full page open, if any: the address names it (`/issues`, ...) in place of the chat. */
	const fullPage: WorkspacePage | null = memoryPageOpen ? "memory" : workPage;
	/** The pull request or issue a chat chip opened in that page. */
	const [workFocus, setWorkFocus] = useState<WorkItemsFocus | null>(null);
	/** Leaves whichever full page (Memory, Pull requests, Issues) is open. */
	const closeFullPages = () => {
		setMemoryPageOpen(false);
		setWorkPage(null);
		modFullPage.close();
	};
	/** A mod's full page (mod-full-page.tsx), in place of the chat like Memory. */
	const modPageKey = useOpenModPage();
	/** The Memory page's view: Blocks first, then this browser's last choice. */
	const [memoryView, setMemoryView] = useState<MemoryView>(DEFAULT_MEMORY_VIEW);
	/** Opens the Memory page in its saved view, in one update: no snap. */
	const openMemoryPage = () => {
		setMemoryView(readSavedMemoryView());
		setWorkPage(null);
		modFullPage.close();
		setMemoryPageOpen(true);
	};
	// A mod's page opened from the sidebar takes the place of the others.
	// biome-ignore lint/correctness/useExhaustiveDependencies: only a newly opened page closes the compact sidebar.
	useEffect(() => {
		if (!modPageKey) return;
		setMemoryPageOpen(false);
		setWorkPage(null);
		if (compact) setProjectsOpen(false);
	}, [modPageKey]);
	const startSession = useServerFn(startProjectAgentSession);
	const resizeThreadMachine = useServerFn(resizeThreadMachineFn);
	const prewarmSession = useServerFn(prewarmProjectAgentSession);
	/** Chats whose machine copy was already asked for in this page. */
	const prewarmedChats = useRef(new Set<string>());
	const deleteSession = useServerFn(deleteProjectAgentSession);
	const deleteProject = useServerFn(deleteOwnedProject);
	const removeChat = useMutation(chatRemoval(queryClient, deleteSession));
	// A project of this computer is removed from the app's own store; the server has none.
	const removeServerOrLocalProject = useCallback(
		async (input: { data: { projectId: string } }) => {
			if (!isLocalProjectId(input.data.projectId)) return deleteProject(input);
			await desktopBridge()?.chats?.removeProject?.({
				id: input.data.projectId,
			});
			await queryClient.invalidateQueries({ queryKey: LOCAL_PROJECTS_KEY });
			return null;
		},
		[deleteProject, queryClient],
	);
	const removeOwnedProject = useMutation(
		projectRemoval(queryClient, removeServerOrLocalProject),
	);
	const [projectsOpen, setProjectsOpen] = useState(
		firstPaint.choices.sidebarOpen,
	);
	// <html data-sidebar> lays the sidebar out (the first-paint script set it).
	const shownProjectsOpen = firstPaint.hydrated && projectsOpen;
	const [inspectorOpen, setInspectorOpen] = useState(savedInspector.open);
	const [inspectorView, setInspectorView] = useState<InspectorView>(
		savedInspector.view,
	);
	/** The agent uses the built-in browser where the person does not see it (browser-panel-open.ts). */
	const [browserIndicator, setBrowserIndicator] = useState(false);
	/** The pull request and issue last clicked in a chat, shown in its side panel. */
	const [clickedReferences, setClickedReferences] = useState<{
		chatId?: string;
		pullRequest?: ShownReference;
		issue?: ShownReference;
	}>({});
	const [selectedFilePath, setSelectedFilePath] = useState<string>();
	/** The canvas the Canvas tab shows; the chat's latest when unset. */
	const [canvasFocus, setCanvasFocus] = useState<CanvasFocus>();
	/** The memory file a chat's memory marker asked the Memory tab to show. */
	const [memoryFocus, setMemoryFocus] = useState<{ path: string }>();
	const [customSplit, setCustomSplit] = useState<number | null>(
		savedInspector.split,
	);
	// A saved open panel where it would cover the chat (a phone, a narrow
	// window) closes as the page hydrates; CSS already shows it closed.
	// biome-ignore lint/correctness/useExhaustiveDependencies: once, as the page hydrates.
	useLayoutEffect(() => {
		const width = workspaceMainRef.current?.getBoundingClientRect().width;
		if (
			firstPaint.choices.compact ||
			(width !== undefined && workspaceNeedsSinglePane(width))
		)
			setInspectorOpen(false);
	}, []);
	// The next page load renders the right panel as it is now. Only the
	// side-by-side layout saves it: on a phone it covers the chat instead.
	useEffect(() => {
		if (!firstPaint.hydrated || singlePane) return;
		// biome-ignore lint/suspicious/noDocumentCookie: one small cookie; cookieStore is missing in older Safari.
		document.cookie = savedInspectorCookie({
			open: inspectorOpen,
			// The browser tab is the app's, never server-rendered: a reload opens the overview.
			view: inspectorView === "browser" ? "overview" : inspectorView,
			split: customSplit,
		});
	}, [
		firstPaint.hydrated,
		singlePane,
		inspectorOpen,
		inspectorView,
		customSplit,
	]);
	const [busyChatIds, setBusyChatIds] = useState<string[]>([]);
	/** Messages sent from this page, by chat: a quick answer can end before any draw shows it busy. */
	const sendsByChat = useRef(new Map<string, number>());
	const chatHarness = useChatHarness<PublicCodexSession>({
		first: () => ({
			chatId: openAtLoad?.id ?? null,
			harnessId: openAtLoad
				? openedChatHarness({
						listedHarnessId: initialChats?.chats.find(
							(chat) => chat.id === openAtLoad.id,
						)?.harnessId,
						connectionProvider: connectedProviderId(openAtLoad.view.connection),
						listedModelId: openAtLoad.view.listedModelId,
					})
				: null,
		}),
		factsOf: harnessFacts,
	});
	const harnessId = chatHarness.harnessId;
	const chatHarnessRef = useRef(chatHarness);
	chatHarnessRef.current = chatHarness;
	const [desktop, setDesktop] = useState<WorkspaceDesktop>({
		status: "stopped",
	});
	const [desktopBusy, setDesktopBusy] = useState(false);
	/** The chat whose desktop is starting; another chat may still start its own. */
	const desktopStartFor = useRef<string | null>(null);
	/** A chat whose Desktop was clicked while its quiet warm-up was running. */
	const desktopClickedWhileWarming = useRef<string | null>(null);
	const [settingsOpen, setSettingsOpen] = useState(false);
	// Mounts the (lazy) Settings overlay once its code is fetched in the idle time.
	const [settingsReady, setSettingsReady] = useState(false);
	useEffect(() => {
		const load = () => {
			void loadProjectSettings().then(() => setSettingsReady(true));
		};
		if (typeof window.requestIdleCallback === "function") {
			const handle = window.requestIdleCallback(load, { timeout: 4000 });
			return () => window.cancelIdleCallback(handle);
		}
		const timer = setTimeout(load, 1500);
		return () => clearTimeout(timer);
	}, []);
	const [settingsSection, setSettingsSection] = useState<SettingsSection>();
	/** The API key a chat's refused message asked to replace. */
	const [replaceKeyId, setReplaceKeyId] = useState<string>();
	/** A deep link's Customize request (`?settings=mods&customize=…`). */
	const [customizePrefill, setCustomizePrefill] = useState<{
		readonly text: string;
		readonly at: number;
	}>();
	// `?settings=import` (the desktop app's menu): open Settings at that section.
	useEffect(() => {
		const section = settingsSectionFromSearch(window.location.search);
		if (!section) return;
		const prefill = customizePrefillFromSearch(window.location.search);
		if (prefill) setCustomizePrefill({ text: prefill, at: Date.now() });
		const here = new URL(window.location.href);
		here.searchParams.delete("settings");
		here.searchParams.delete("customize");
		window.history.replaceState(
			window.history.state,
			"",
			`${here.pathname}${here.search}${here.hash}`,
		);
		setSettingsSection(section);
		setSettingsOpen(true);
	}, []);
	// Back from an MCP provider's sign-in page: reopen the panel that started it.
	useEffect(() => {
		const result = mcpSignInResult(window.location.search);
		if (!result) return;
		const back = takeMcpSignInReturn();
		const here = new URL(window.location.href);
		here.searchParams.delete("mcpSignIn");
		window.history.replaceState(
			window.history.state,
			"",
			`${here.pathname}${here.search}${here.hash}`,
		);
		setSettingsSection(back?.section ?? "plugins");
		setSettingsOpen(true);
		void queryClient.invalidateQueries({ queryKey: ["mcp-servers"] });
		void queryClient.invalidateQueries({ queryKey: ["plugins"] });
		if (result === "ok") toast.success("Signed in.");
		else if (result === "cancelled") toast("Sign-in was cancelled.");
		else toast.error("Sign-in didn't complete. Try again.");
	}, [queryClient]);
	const [composerDraft, setComposerDraft] = useState(
		!openAtLoad && typedBeforeHydration !== "",
	);
	const [projectPickerOpen, setProjectPickerOpen] = useState(false);
	// The composer's project picker shows the add-project flow (folder, GitHub, new repository, several).
	const [projectPickerAdding, setProjectPickerAdding] = useState(false);
	const composerDraftRef = useRef(false);
	composerDraftRef.current = composerDraft;
	/** Set from a draft send until its new chat's first view arrives. */
	const pendingNewChatRef = useRef(false);
	const sessionEpoch = useRef(0);
	/** The epoch in which New chat is creating a chat; nothing else gets selected meanwhile. */
	const creatingChatEpoch = useRef<number | null>(null);
	// Settles true when the first message can go (the new chat's id landed, or making it
	// failed and the send makes the chat itself), false when the person went elsewhere: a
	// first message sent before then waits for it (sendAfterChatCreated).
	const chatCreation = useRef<{
		readonly promise: Promise<boolean>;
		readonly settle: (made: boolean) => void;
	} | null>(null);
	// The composer's send of the latest render: a held first message sends through it once the chat exists.
	// biome-ignore lint/suspicious/noExplicitAny: the composer's own send keeps the signature its component gives it.
	type ComposerSend = (...args: any[]) => Promise<ComposerSendResult>;
	const composerSendRef = useRef<ComposerSend | null>(null);
	const rememberSend = <Send,>(send: Send): Send => {
		composerSendRef.current = send as unknown as NonNullable<
			typeof composerSendRef.current
		>;
		return send;
	};
	/** The chat New chat, or a first message, created last; its composer is the one the person typed into meanwhile. */
	const createdChatId = useRef<string | null>(null);
	/**
	 * A new chat a browser starts on a computer gets its id there, after the
	 * first Enter: that id by the one this page drew the chat under, and back.
	 */
	const startedAs = useRef(new Map<string, string>());
	const drawnAs = useRef(new Map<string, string>());
	/**
	 * The composer is keyed by its chat, except that New chat's chat keeps the
	 * composer it showed while being created, as does a chat started on a
	 * computer: the text typed (and the focus) meanwhile survive the chat
	 * getting its id.
	 */
	const composerKey = useRef({
		chatId: null as string | null,
		key: "new",
		n: 0,
	});
	if (composerKey.current.chatId !== session.agentSessionId) {
		const previous = composerKey.current;
		const n = previous.n + 1;
		composerKey.current = {
			chatId: session.agentSessionId,
			key:
				(previous.chatId === null &&
					session.agentSessionId === createdChatId.current) ||
				(previous.chatId !== null &&
					startedAs.current.get(previous.chatId) === session.agentSessionId)
					? previous.key
					: (session.agentSessionId ?? `new:${n}`),
			n,
		};
	}
	const selectedSessionIdRef = useRef<string | undefined>(undefined);
	/** A send waiting for the ChatGPT device code to be entered. */
	const pendingSendRef = useRef<PendingSend | null>(null);
	const [composerPrefill, setComposerPrefill] = useState<{
		readonly text: string;
		readonly at: number;
		readonly send?: boolean;
		readonly messageId?: string;
		readonly append?: boolean;
	}>();
	// The message box takes it in its own effect (children's run first); it
	// must not come back when another chat's box mounts later. One to send
	// by itself stays until the box sends it (the box can remount while its
	// chat is created), and only for the chat it was made for.
	useEffect(() => {
		if (composerPrefill && !composerPrefill.send) setComposerPrefill(undefined);
	}, [composerPrefill]);
	/**
	 * The chat view project setup opened (its session epoch): its sends are
	 * flagged as a setup chat. Opening another chat moves the epoch on.
	 */
	const environmentSetupEpochRef = useRef<number | null>(null);
	/** The chat view a request to send by itself was made for (project setup, Customize): only its box takes it. */
	const autoSendEpochRef = useRef<number | null>(null);
	// A message sent while the project's environment is still being set up
	// shows in the chat with the setup's progress, then goes by itself. A
	// failed setup keeps it there (Retry, Send anyway); it is never dropped.
	const heldForSetupRef = useRef<PendingSend | null>(null);
	const [heldForSetup, setHeldForSetup] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	/**
	 * The open chat's held message once the environment is ready: the server
	 * sends it, and the chat is read until its turn shows (an idle chat has
	 * no stream or poll that would bring it).
	 */
	const [awaitedHeld, setAwaitedHeld] = useState<{
		readonly chatId: string;
		readonly messageId: string;
		readonly since: number;
	} | null>(null);
	const awaitedHeldRef = useRef(awaitedHeld);
	awaitedHeldRef.current = awaitedHeld;
	const [heldMessage, setHeldMessage] = useState<{
		readonly projectId: string;
		readonly messageId: string;
		readonly text: string;
		readonly startsNewChat: boolean;
	} | null>(null);
	/** The chat the user pressed Stop in; its idle view then unlocks the composer. */
	const stopRequestedFor = useRef<string | null>(null);
	// Rendered: the chat whose Stop request has not answered yet.
	const [stoppingChatId, setStoppingChatId] = useState<string | null>(null);
	const abandonSendRef = useRef<
		(pending: PendingSend, message: string | null) => void
	>(() => undefined);
	const deliverSendRef = useRef<
		(pending: PendingSend, view: PublicCodexSession) => Promise<void>
	>(async () => undefined);
	const sessionViews = useRef(new Map<string, PublicCodexSession>());
	// Whether the reader is at the open chat's end (the list says so): only
	// then are the older pages they scrolled back through let go.
	const readerAtEnd = useRef(true);
	const onReaderAtEnd = useCallback((atEnd: boolean) => {
		readerAtEnd.current = atEnd;
		if (!atEnd) return;
		setSession((current) => withoutDistantPages(current));
		const chatId = currentSessionRef.current.agentSessionId;
		const held = chatId ? sessionViews.current.get(chatId) : undefined;
		if (chatId && held)
			sessionViews.current.set(chatId, withoutDistantPages(held));
	}, []);
	/** Chats running in the background: their views stay (rememberView). */
	const keepViewIds = useRef<readonly string[]>([]);
	/** What this page sent that no server view is known to hold yet (session-item.ts). */
	const sendsRef = useRef<SendRecord[]>([]);
	/** Waiting messages removed on this page: a read already under way must not bring one back. */
	const removedQueued = useRef(new Set<string>());
	/** Waiting messages the person pressed Send on here (open-view-reconcile.ts, `released`). */
	const releasedQueued = useRef(new Set<string>());
	const sendConfirmer = useRef(
		createSendConfirmer({
			reread: () => refetchOpenSession.current(),
			unconfirmed: (messageId) =>
				sendsRef.current.some(
					(send) => send.id === messageId && send.confirmedAt === undefined,
				),
			onUnconfirmed: (messageId) => {
				// Its computer has it: sent, only not read back yet.
				if (
					sendsRef.current.some(
						(send) => send.id === messageId && send.accepted,
					)
				)
					return;
				setSession((current) => ({
					...current,
					items: current.items.map((item) =>
						item.kind === "userMessage" && item.id === messageId
							? { ...item, sending: true as const }
							: item,
					),
				}));
			},
		}),
	);
	useEffect(() => {
		const confirmer = sendConfirmer.current;
		return () => confirmer.stopAll();
	}, []);
	/** When each held view was last read from the server (none: a copy restored from storage). */
	const viewHeldAt = useRef(new Map<string, number>());
	/** Held views that came from the browser's cache, not yet read again. */
	const restoredChats = useRef(new Set<string>());
	/** The epoch whose open chat has shown a server view (a cached one then stays out). */
	const serverViewEpoch = useRef(-1);
	// A chat opened with no held view, until the server's read lands: it shows
	// the chat layout (not the new-chat welcome) while it loads.
	const [loadingChatId, setLoadingChatId] = useState<string | null>(null);
	// The chat the server rendered open is held like a read one: nothing reads it again now.
	useState(() => {
		if (!openAtLoad || !initialChats) return;
		sessionViews.current.set(openAtLoad.id, openAtLoad.view);
		const { queryKey } = sessionReconciliationQuery(
			{
				projectId: initialChats.projectId,
				sessionId: openAtLoad.id,
				harnessId: listedChatHarnessId(
					initialChats.chats,
					openAtLoad.id,
					harnessId,
				),
			},
			sessionEpoch.current,
		);
		queryClient.setQueryData(queryKey, {
			epoch: sessionEpoch.current,
			view: openAtLoad.view,
		});
	});
	/** Chat views being read ahead of a click, by chat id; an open takes them over. */
	const viewReads = useRef(
		new Map<string, Promise<PublicCodexSession | null>>(),
	);
	/** Reads the open chat as small deltas over its last server view (session-delta-reader.ts). */
	const sessionDeltaReader = useMemo(
		() =>
			createSessionDeltaReader({
				read: (data) => readSessionDelta({ data }),
			}),
		[],
	);
	/** The open chat's read: one already under way (a hover, the page's first chat), else a delta or a new one. */
	const readOpenChat = useCallback(
		async (selection: {
			projectId: string;
			sessionId: string;
			harnessId: AgentProviderId;
		}) =>
			sessionDeltaReader.read(
				selection,
				() =>
					viewReads.current.get(selection.sessionId) ?? Promise.resolve(null),
			),
		[sessionDeltaReader],
	);
	// The page's latest chat is read before the page's other reads queue
	// ahead of it; opening it then takes this read over.
	useLayoutEffect(() => {
		const first = initialChats?.chats[0];
		if (first) readAheadRef.current(first.id);
	}, [initialChats]);
	const bumpSessionEpoch = useCallback(() => {
		sessionEpoch.current += 1;
		return sessionEpoch.current;
	}, []);
	const rememberSessionView = useCallback(
		(next: PublicCodexSession) => {
			if (!next.agentSessionId) return;
			// Older pages the reader loaded stay with the chat's newer view,
			// while they read them: a chat in the background, or one read at its
			// end, holds only its latest pages.
			viewHeldAt.current.set(next.agentSessionId, Date.now());
			const merged = withEarlierPages(
				sessionViews.current.get(next.agentSessionId),
				next,
			);
			const reading =
				next.agentSessionId === currentSessionRef.current.agentSessionId &&
				!readerAtEnd.current;
			rememberView(
				sessionViews.current,
				next.agentSessionId,
				reading ? merged : withoutDistantPages(merged),
				// The open chat and the chats running in the background stay.
				new Set(
					[
						currentSessionRef.current.agentSessionId,
						...keepViewIds.current,
					].filter((id): id is string => Boolean(id)),
				),
			);
			restoredChats.current.delete(next.agentSessionId);
			if (!selectedProject?.id) return;
			chatCache?.write(selectedProject.id, next);
			const chatId = next.agentSessionId;
			queryClient.setQueryData(
				["agent-sessions", selectedProject.id],
				(current: readonly SidebarChat[] | undefined) =>
					withChatTurnStatus(
						current ?? [],
						chatId,
						next.turnStatus,
						// A view held without its items says nothing about what it waits on.
						next.items.length
							? chatWaitingOn(next.items, next.turnStatus)
							: undefined,
					),
			);
		},
		[queryClient, selectedProject?.id, chatCache],
	);
	// A browser given a chat on a computer already open (a link, a reload): the
	// server's render holds no content for it and nothing reads it again, so read
	// it live once now (the click path does this through the same readSession).
	// biome-ignore lint/correctness/useExhaustiveDependencies: once, for the chat the server opened.
	useEffect(() => {
		if (!openAtLoad || !initialChats || !needsLiveRead(openAtLoad.view)) return;
		const chatId = openAtLoad.id;
		void readSession({
			data: {
				projectId: initialChats.projectId,
				sessionId: chatId,
				harnessId: listedChatHarnessId(initialChats.chats, chatId, harnessId),
			},
		})
			.then((view) => {
				if (view.agentSessionId !== chatId) return;
				rememberSessionView(view);
				setSession((current) =>
					current.agentSessionId === chatId ? view : current,
				);
			})
			.catch(() => undefined);
	}, []);
	const liveProgress = useRef<LiveProgressMark>(null);
	/** The chat whose progress stream is open now (its view is then read rarely). */
	const progressStreamOpen = useRef<string | null>(null);
	const refetchOpenSession = useRef<() => unknown>(() => {});
	/** The open project's setup chat (the server starts it; it never opens by itself). */
	const setupChatIdRef = useRef<string | undefined>(undefined);
	const applySessionView = useCallback(
		(epoch: number, received: PublicCodexSession) => {
			if (epoch !== sessionEpoch.current) return;
			// A draft (a project just picked, no chat yet) keeps its empty view,
			// but takes the account's sign-in, models and send permission, or
			// Send stays disabled until the person starts a new chat by hand.
			if (composerDraftRef.current) {
				setSession((current) => withSendFields(current, received));
				return;
			}
			// With no chat open (a new project's empty chat), the setup chat's
			// own transcript and running turn never land on the person's
			// composer (they would make Send a queue or a stop); the account's
			// connection, models and canSend in the same view still do, or Send
			// would wait on a connection that never arrives.
			let next: PublicCodexSession =
				!selectedSessionIdRef.current &&
				received.agentSessionId &&
				received.agentSessionId === setupChatIdRef.current
					? {
							...received,
							agentSessionId: null,
							workspaceId: null,
							selectedBranch: undefined,
							listedModelId: "",
							turnStatus: "idle",
							items: [],
							hasOlderItems: false,
							usage: undefined,
						}
					: received;
			const opensWithNoneOpen = !selectedSessionIdRef.current;
			if (pendingNewChatRef.current && next.agentSessionId) {
				// The draft send's new chat: adopt it before the open-chat check.
				pendingNewChatRef.current = false;
				selectedSessionIdRef.current = next.agentSessionId;
			}
			// New chat is asking for its id: a view naming a chat is the old one's.
			if (
				sessionViewHeldWhileCreatingChat({
					creatingChat: creatingChatEpoch.current === sessionEpoch.current,
					agentSessionId: next.agentSessionId,
				})
			)
				return;
			// The chat this composer's own message (or sign-in) made keeps the
			// composer: the next message may be half typed in it.
			if (opensWithNoneOpen && next.agentSessionId)
				createdChatId.current = next.agentSessionId;
			const openChatId = selectedSessionIdRef.current;
			if (
				openChatId &&
				next.agentSessionId &&
				!sessionViewAppliesToOpenChat({
					openChatId,
					agentSessionId: next.agentSessionId,
				})
			) {
				return;
			}
			serverViewEpoch.current = epoch;
			setLoadingChatId(null);
			setSession((current) => {
				// This runs at a later render, and again when React rebases it: after
				// New chat or another chat's open it must not select this view's chat.
				if (
					!sessionViewUpdateIsCurrent({
						epoch,
						currentEpoch: sessionEpoch.current,
					})
				)
					return current;
				// Confirmed by what the server's view held (not by what is shown).
				const serverItems = next.items;
				const chatId = next.agentSessionId;
				if (
					chatId &&
					chatId === current.agentSessionId &&
					(chatMovedToCloud(chatId) ||
						localEntriesRef.current?.find((entry) => entry.id === chatId)
							?.movedToCloud) &&
					!sentAfterMove.current.has(chatId) &&
					cloudCopyEndsEarlier(
						current.items.map((item) => item.id),
						serverItems.map((item) => item.id),
					)
				)
					return withSendFields(current, next);
				const reconciled = reconcileOpenView({
					current,
					received: next,
					sends: sendsRef.current,
					removed: removedQueued.current,
					released: releasedQueued.current,
					computerTurnRuns: computerTurn(current.agentSessionId) === "running",
					progressFresh:
						next.turnStatus === "running" &&
						progressIsFresh(
							liveProgress.current,
							next.agentSessionId,
							Date.now(),
						),
					stopRequested: Boolean(
						next.agentSessionId &&
							stopRequestedFor.current === next.agentSessionId,
					),
					awaitedHeldMessageId:
						awaitedHeldRef.current?.chatId === next.agentSessionId
							? awaitedHeldRef.current?.messageId
							: undefined,
				});
				sendsRef.current = sendsAfterView(
					sendsRef.current,
					serverItems,
					Date.now(),
				);
				if (!reconciled) return current;
				next = reconciled;
				rememberSessionView(next);
				if (next.agentSessionId) setSelectedSessionId(next.agentSessionId);
				chatHarnessRef.current.landed(
					next,
					connectedProviderId(next.connection),
				);
				return next;
			});
		},
		[rememberSessionView],
	);
	const connect = useServerFn(connectCodexSession);
	const applySessionViewRef = useRef(applySessionView);
	applySessionViewRef.current = applySessionView;
	const sendTask = useServerFn(sendCodexSessionTask);
	const readCloudConsent = useServerFn(readCloudConsentFn);
	const [cloudAsk, setCloudAsk] = useState<{
		readonly proceed: () => void;
		readonly cancel: () => void;
	} | null>(null);
	/**
	 * The desktop app asks the cloud question once per account (the privacy
	 * card, else this dialog) before a send that would reach the cloud. A
	 * computer chat, a local model and the web never ask. Cancel sends nothing
	 * and leaves the draft (the composer restores it on "unsent").
	 */
	function withCloudConsent<
		Args extends [string, string, { readonly localPlace?: unknown }?],
	>(
		send: (...args: Args) => Promise<ComposerSendResult>,
	): (...args: Args) => Promise<ComposerSendResult> {
		return (...args) => {
			const [, modelId, options] = args;
			const toCloud = sendRunsInCloud({
				localModel: parseLocalRouteId(modelId) !== null,
				newLocalPlace: Boolean(options?.localPlace),
				chatPlace: null,
			});
			if (
				!toCloud ||
				!userId ||
				desktopBridge() === null ||
				readCloudConsentFlag(userId)
			)
				return send(...args);
			return queryClient
				.fetchQuery({
					queryKey: ["cloud-consent", userId],
					queryFn: () => readCloudConsent(),
					staleTime: Number.POSITIVE_INFINITY,
				})
				.catch(() => ({ answered: false }))
				.then(
					(state) =>
						new Promise<ComposerSendResult>((settle) => {
							if (state.answered) {
								writeCloudConsentFlag(userId);
								void send(...args).then(settle);
								return;
							}
							setCloudAsk({
								proceed: () => {
									setCloudAsk(null);
									void send(...args).then(settle);
								},
								cancel: () => {
									setCloudAsk(null);
									settle("unsent");
								},
							});
						}),
				);
		};
	}
	const stopTurn = useServerFn(stopCodexSessionTurn);
	const removeQueued = useServerFn(removeQueuedSessionMessage);
	const updateQueued = useServerFn(updateQueuedSessionMessage);
	const releaseQueued = useServerFn(releaseQueuedSessionMessage);
	const loadDesktop = useServerFn(getWorkspaceDesktop);
	const startDesktop = useServerFn(startWorkspaceDesktopFn);
	const prepareDesktop = useServerFn(prepareWorkspaceDesktopFn);
	const readChanges = useServerFn(readWorkspaceChangesFn);
	const resumeMachine = useServerFn(resumeWorkspaceMachineFn);
	/** When this page last asked each chat's machine to wake. */
	const resumedMachines = useRef(new Map<string, number>());
	/**
	 * The page's first chat has been read. The slower side reads (git changes,
	 * the desktop's state, each a machine call) wait for it, so the page's
	 * first transcript does not queue behind them.
	 */
	const [firstChatRead, setFirstChatRead] = useState(false);
	// Git in the workspace is the source of truth for what changed; the
	// transcript only fills in while the machine is asleep. Only the right
	// panel shows git's changes: while it is closed, a switch reads none.
	// A chat on a computer has no cloud checkout to read: its turns report
	// their own changes as items.
	const chatOnComputer = Boolean(
		session.listedModelId && parseLocalRouteId(session.listedModelId),
	);
	const chatPlacement = useChatPlacement(
		selectedSessionId ?? null,
		chatOnComputer,
	);
	// The chat's place once read stays (the model id the page holds can read blank between refreshes): the panel's Terminal and Files keep to this computer.
	const computerChat = chatOnComputer || chatPlacement.data?.place === "device";
	const chatComputers = useComputers(chatOnComputer && inspectorOpen);
	// A project of one of their computers: a new chat there starts on it, in the project's folder.
	const projectComputerPlace = selectedProject
		? computerSidebar.places.get(selectedProject.id)
		: undefined;
	const projectComputer = useMemo(
		() =>
			projectComputerPlace
				? {
						deviceId: projectComputerPlace.deviceId,
						folder: projectComputerPlace.folderId,
					}
				: undefined,
		[projectComputerPlace],
	);
	const sidebarLocalRows = useMemo(
		() =>
			computerSidebar.rows.length
				? [...localRows, ...computerSidebar.rows]
				: localRows,
		[localRows, computerSidebar.rows],
	);
	const thisComputer = useLocalChats();
	const chatPlace = useMemo((): ChatPlace | undefined => {
		const sessionId = selectedSessionId;
		if (!chatOnComputer || !sessionId) return undefined;
		const placed =
			chatPlacement.data?.place === "device" ? chatPlacement.data : null;
		const folder = placed?.folder ?? null;
		const bridge = desktopBridge();
		const here = Boolean(
			placed?.deviceId &&
				thisComputer?.deviceId === placed.deviceId &&
				folder &&
				bridge?.local?.revealChat,
		);
		return {
			sessionId,
			computerName:
				chatComputers.data?.devices.find((d) => d.id === placed?.deviceId)
					?.name ?? null,
			folder,
			...(here && folder && bridge?.local?.revealChat
				? {
						reveal: {
							platform: bridge.platform,
							run: () => {
								const reveal = () =>
									void bridge.local
										?.revealChat?.(folder, sessionId)
										.catch((error: unknown) => {
											const view = desktopErrorView(error);
											toast.error(view.message, {
												...(view.action === "choose-folder" && bridge.local
													? {
															action: {
																label: "Choose folder",
																onClick: () => {
																	void chooseChatFolderAgain(
																		bridge.local ?? {},
																		{ folder, repository: null },
																	).then((result) =>
																		result.done
																			? reveal()
																			: result.message
																				? toast.error(result.message)
																				: undefined,
																	);
																},
															},
														}
													: {}),
											});
										});
								reveal();
							},
						},
					}
				: {}),
		};
	}, [
		chatOnComputer,
		selectedSessionId,
		chatPlacement.data,
		chatComputers.data,
		thisComputer?.deviceId,
	]);
	// Files reads the chat's worktree here only in the app on the computer it runs on.
	const localFiles = useMemo((): LocalChatFiles | undefined => {
		const local = desktopBridge()?.local;
		const placed =
			chatPlacement.data?.place === "device" ? chatPlacement.data : null;
		if (
			!computerChat ||
			!selectedSessionId ||
			!placed?.folder ||
			!placed.deviceId ||
			thisComputer?.deviceId !== placed.deviceId ||
			!local?.listChatFiles ||
			!local.readChatFile
		)
			return undefined;
		return { folder: placed.folder, sessionId: selectedSessionId };
	}, [
		computerChat,
		selectedSessionId,
		chatPlacement.data,
		thisComputer?.deviceId,
	]);
	const gitChanges = useQuery({
		queryKey: ["workspace-changes", selectedProject?.id, selectedSessionId],
		queryFn: () =>
			readChanges({
				data: { projectId: selectedProject?.id, sessionId: selectedSessionId },
			}),
		enabled: Boolean(
			!chatOnComputer &&
				selectedProject?.id &&
				!isLocalProjectId(selectedProject.id) &&
				selectedSessionId &&
				firstChatRead &&
				inspectorOpen,
		),
		// Polls only while a turn runs: a read is a guest command, and polling
		// between turns kept the VM from pausing. Opening the panel, window
		// focus and a turn's end read (git-changes-polling.ts).
		...gitChangesPolling(
			session.turnStatus,
			() =>
				!!selectedSessionId && progressStreamOpen.current === selectedSessionId,
		),
		staleTime: 5_000,
	});
	const refetchChanges = gitChanges.refetch;
	const gitChangesShown = useRef(inspectorOpen && !chatOnComputer);
	gitChangesShown.current = inspectorOpen && !chatOnComputer;
	// While the turn streams, a finished tool step (an edit, a command) is
	// when git may have changed: read then, at most once a minute, not on a timer.
	const changesMark = changesReadMark(session.items);
	const changesReadAt = useRef(0);
	const changesReadTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `changesMark` is the trigger: it grows as tool steps finish.
	useEffect(() => {
		if (
			!gitChangesShown.current ||
			!isTurnRunning(session.turnStatus) ||
			!selectedSessionId ||
			progressStreamOpen.current !== selectedSessionId ||
			changesReadTimer.current !== undefined
		)
			return;
		const read = () => {
			changesReadTimer.current = undefined;
			changesReadAt.current = Date.now();
			void refetchChanges({ cancelRefetch: false });
		};
		const delay = hubReadDelayMs(
			changesReadAt.current,
			Date.now(),
			STREAMED_CHANGES_READ_MS,
		);
		if (delay === 0) read();
		else changesReadTimer.current = setTimeout(read, delay);
	}, [changesMark, session.turnStatus, selectedSessionId, refetchChanges]);
	useEffect(
		() => () => {
			clearTimeout(changesReadTimer.current);
			changesReadTimer.current = undefined;
		},
		[],
	);
	const changesTurnStatus = useRef(session.turnStatus);
	useEffect(() => {
		const was = changesTurnStatus.current;
		changesTurnStatus.current = session.turnStatus;
		// A finished turn is when the agent's edits settle; show them right away.
		if (
			gitChangesShown.current &&
			isTurnRunning(was) &&
			!isTurnRunning(session.turnStatus)
		)
			void refetchChanges();
	}, [session.turnStatus, refetchChanges]);
	// A chat on this computer: the turns' changes plus what the worktree has
	// changed since its last commit (a file saved in Files), read here.
	const worktreeChanges = useQuery({
		...localChangesQuery(localFiles ?? { folder: "", sessionId: "" }),
		enabled: Boolean(localFiles) && inspectorOpen,
		refetchOnWindowFocus: true,
	});
	const refetchWorktreeChanges = worktreeChanges.refetch;
	const worktreeTurnStatus = useRef(session.turnStatus);
	useEffect(() => {
		const was = worktreeTurnStatus.current;
		worktreeTurnStatus.current = session.turnStatus;
		// A finished turn commits what is in the worktree: its own entry replaces ours.
		if (
			localFiles &&
			inspectorOpen &&
			isTurnRunning(was) &&
			!isTurnRunning(session.turnStatus)
		)
			void refetchWorktreeChanges();
	}, [session.turnStatus, localFiles, inspectorOpen, refetchWorktreeChanges]);
	const fileChanges =
		chatOnComputer || localFiles
			? withWorktreeChanges(
					fileChangesFromSessionItems(session.items),
					localFiles ? worktreeChanges.data : undefined,
				)
			: (gitChanges.data ?? fileChangesFromSessionItems(session.items));
	const canvases = useMemo(() => chatCanvases(session.items), [session.items]);
	// A card's Open: one function for the whole chat, so memoized cards keep it.
	const openCanvas = useStableCallback((focus: CanvasFocus) => {
		setCanvasFocus(focus);
		openInspector("canvas");
	});
	/** A canvas's notes or prompt button: into the message box, never sent by itself. */
	const composeFromCanvas = useStableCallback(
		(text: string, mode: "append" | "replace") =>
			setComposerPrefill({
				text,
				at: Date.now(),
				...(mode === "append" ? { append: true } : {}),
			}),
	);
	const sessionTitle = sessionTitleFromItems(session.items);
	// Mods with "chat.read" read the open chat; mods that list turn events hear them.
	const chatForMods = useRef({
		id: session.agentSessionId,
		title: "",
		items: session.items,
	});
	chatForMods.current = {
		id: session.agentSessionId,
		title: sessionTitle ?? "",
		items: session.items,
	};
	useEffect(() => {
		modPage.setChat(() =>
			modChatView(
				chatForMods.current.id ?? null,
				chatForMods.current.title,
				chatForMods.current.items,
			),
		);
		return () => modPage.setChat(null);
	}, []);
	// The thread list for mods with "threads.read" (mod-surface-services.ts).
	const chatsForMods = useRef(projectChats);
	chatsForMods.current = projectChats;
	useEffect(
		() =>
			modThreads.setReader(() =>
				modThreadsOf(chatsForMods.current, projectDisplayName),
			),
		[],
	);
	// A mod's part opens a file of the open chat as a click on its name does.
	const openFileForMods = useRef<(path: string) => boolean>(() => false);
	openFileForMods.current = (path) => {
		if (!session.agentSessionId) return false;
		openMentionedFile(path);
		return true;
	};
	useEffect(
		() => modPage.setFiles({ open: (path) => openFileForMods.current(path) }),
		[],
	);
	const turnForMods = useRef({
		status: session.turnStatus,
		chatId: session.agentSessionId,
		sent: session.items.filter((item) => item.kind === "userMessage").length,
	});
	useEffect(() => {
		const before = turnForMods.current;
		const chatId = session.agentSessionId ?? null;
		const sent = session.items.filter(
			(item) => item.kind === "userMessage",
		).length;
		turnForMods.current = { status: session.turnStatus, chatId, sent };
		markAgentTurn(document.documentElement, session.turnStatus === "running");
		// Another chat opened: nothing happened in it.
		if (before.chatId !== chatId) return;
		if (sent > before.sent) modRuntime.emit("message.sent", { chatId });
		if (before.status !== "running" && session.turnStatus === "running")
			modRuntime.emit("turn.started", { chatId });
		if (before.status === "running" && session.turnStatus !== "running")
			modRuntime.emit("turn.finished", {
				chatId,
				usage: lastTurnUsage(session.items),
			});
	}, [session.turnStatus, session.items, session.agentSessionId]);
	useEffect(() => () => markAgentTurn(document.documentElement, false), []);
	const hasUserMessage = Boolean(lastUserMessageText(session.items));
	const listedPullRequests = pullRequestsAcrossRepositories(
		projectRepositories.map((repository, index) => ({
			repository,
			pullRequests: repositoryPullRequests[index]?.data?.pullRequests,
		})),
	);
	// Until every repository's PR list is read (it comes from GitHub after the
	// page loads), rows keep the PR this browser saw last, as the server
	// rendered them; then the live list decides.
	const pullRequestsRead = projectRepositories.every(
		(repository, index) =>
			!(repository.installationId && repository.repositoryId) ||
			repositoryPullRequests[index]?.data !== undefined ||
			repositoryPullRequests[index]?.isError,
	);
	const sidebarChats = (
		(selectedProject && computerSidebar.chats.get(selectedProject.id)) ??
		withLocalChatTitles(
			selectedProject
				? withLocalChats(
						chats.data ?? [],
						(chats.isError || isLocalProjectId(selectedProject.id)) &&
							localEntries
							? localEntries
							: null,
						selectedProject.id,
					)
				: (chats.data ?? []),
			localChatTitleMap,
			localNamedIds,
		)
	).map((chat) => {
		if (!pullRequestsRead)
			return { ...chat, pr: savedSidebarPr(savedPullRequests, chat.id) };
		const mark = sidebarChatPrMarkForWorkspace({
			workspaceId: chat.workspaceId,
			workingBranch: chat.workingBranch,
			pullRequests: listedPullRequests,
		});
		return { ...chat, pr: mark?.pr ?? null };
	});
	// The chat working on each pull request, by its head branch.
	const pullRequestChats = new Map<string, PullRequestChat>();
	for (const chat of sidebarChats) {
		const head =
			chat.workingBranch ||
			(chat.workspaceId ? workspacePublicationBranch(chat.workspaceId) : null);
		if (!head || pullRequestChats.has(head)) continue;
		pullRequestChats.set(head, {
			id: chat.id,
			title: chat.title,
			working: chat.turnStatus === "running",
		});
	}
	// The same for every project's chats, by repository: the Pull requests page.
	const pullRequestChatsByRepository = new Map<
		number,
		Map<string, PullRequestChat>
	>();
	for (const { project, chats: listed } of projectChats) {
		for (const repository of repositoriesForProject(project)) {
			const byHead =
				pullRequestChatsByRepository.get(repository.repositoryId) ??
				new Map<string, PullRequestChat>();
			for (const chat of listed) {
				const head =
					chat.workingBranch ||
					(chat.workspaceId
						? workspacePublicationBranch(chat.workspaceId)
						: null);
				if (!head || byHead.has(head)) continue;
				byHead.set(head, {
					id: chat.id,
					title: chat.title,
					working: chat.turnStatus === "running",
				});
			}
			pullRequestChatsByRepository.set(repository.repositoryId, byHead);
		}
	}
	// The chat started for each issue, by repository and issue number: its title
	// says which ("Issue #12: ..."), as startIssueChat names it. Newest first.
	const issueChatsByRepository = new Map<
		number,
		Map<number, PullRequestChat>
	>();
	for (const { project, chats: listed } of projectChats) {
		for (const repository of repositoriesForProject(project)) {
			const byIssue =
				issueChatsByRepository.get(repository.repositoryId) ??
				new Map<number, PullRequestChat>();
			for (const chat of listed) {
				const number = issueNumberFromChatTitle(chat.title);
				if (number === null || byIssue.has(number)) continue;
				byIssue.set(number, {
					id: chat.id,
					title: chat.title,
					working: chat.turnStatus === "running",
				});
			}
			issueChatsByRepository.set(repository.repositoryId, byIssue);
		}
	}
	// The next page load renders the rows with the PRs read now.
	const livePrMarks =
		pullRequestsRead && chats.data
			? JSON.stringify(sidebarChats.map((chat) => [chat.id, chat.pr ?? null]))
			: null;
	useEffect(() => {
		if (!livePrMarks) return;
		const listed = (
			JSON.parse(livePrMarks) as [string, SidebarPullRequest | null][]
		).map(([id, pr]) => ({ id, pr }));
		const saved = savedSidebarPrsFromCookies(document.cookie);
		const next = nextSavedSidebarPrs(saved, listed);
		if (savedSidebarPrsValue(next) === savedSidebarPrsValue(saved)) return;
		// biome-ignore lint/suspicious/noDocumentCookie: one small cookie; cookieStore is missing in older Safari.
		document.cookie = savedSidebarPrsCookie(next);
	}, [livePrMarks]);
	const activeProjectId = selectedProject?.id;
	const activeSessionId =
		selectedSessionId ?? session.agentSessionId ?? undefined;
	// A reload opens this chat again (open-chat-cookie.ts).
	useEffect(() => {
		// biome-ignore lint/suspicious/noDocumentCookie: one small cookie; cookieStore is missing in older Safari.
		document.cookie = openChatCookie(activeProjectId, activeSessionId);
	}, [activeProjectId, activeSessionId]);
	// The user's hub socket (openUserHub, below): while it delivers signals,
	// the side reads here are read when their topic changes, not polled.
	const hubConnection = useHubConnection();
	const hubPushes = hubDelivery(hubConnection);
	// When each chat's helpers were last read whole (HELPER_FULL_READ_MS).
	const tasksFullReadAt = useRef<Record<string, number>>({});
	// A browser learns a chat lives on a computer after its first reads: its
	// helpers are read again, from that computer.
	useEffect(
		() =>
			onComputerChat((chatId) => {
				if (chatId === activeSessionId)
					void queryClient.invalidateQueries({
						queryKey: chatSideKeys.tasks(activeProjectId, chatId),
					});
			}),
		[activeProjectId, activeSessionId, queryClient],
	);
	const agentTasks = useQuery({
		queryKey: chatSideKeys.tasks(activeProjectId, activeSessionId),
		queryFn: async () => {
			// A chat that stays on this computer keeps its helpers in the app's
			// own store (docs/local-helpers.md): read them there, ask no server.
			const localChats = desktopBridge()?.chats;
			if (localChats && activeSessionId) {
				const local = await readLocalHelperTasks(
					localChats,
					activeSessionId,
					harnessId,
				);
				if (local) return local;
			}
			// A browser showing a chat that lives on a computer reads its helpers
			// from that computer, as the app does from its store.
			const computer = computerHelperTasks(
				await readComputerHelpers(activeSessionId),
				activeSessionId ?? "",
				harnessId,
			);
			if (computer) return computer;
			// The server has no helpers of a computer's project: keep what was read.
			if (isLocalProjectId(activeProjectId))
				return (
					queryClient.getQueryData<readonly AgentTaskActivity[]>(
						chatSideKeys.tasks(activeProjectId, activeSessionId),
					) ?? []
				);
			// Helpers' transcripts the page already holds are not sent again:
			// finished ones not at all, working ones as only the rows written
			// since (each read was megabytes, every few seconds).
			const key = chatSideKeys.tasks(activeProjectId, activeSessionId);
			const held = queryClient.getQueryData<readonly AgentTaskActivity[]>(key);
			const read = (known: Record<string, string>, fresh: boolean) =>
				listProjectAgentTasks({
					data: {
						projectId: activeProjectId,
						rootSessionId: activeSessionId,
						known,
						deltas: true,
						fresh,
					},
				});
			const chat = activeSessionId ?? "";
			const next = await read(
				knownHelperRevisions(held),
				Date.now() - (tasksFullReadAt.current[chat] ?? 0) >=
					HELPER_FULL_READ_MS,
			);
			// A read that sent no delta read the helpers whole.
			if (!next.some((task) => task.itemsDelta))
				tasksFullReadAt.current[chat] = Date.now();
			const merged = mergeAgentTaskActivity(held, next);
			if (merged) return merged;
			tasksFullReadAt.current[chat] = Date.now();
			return (await read({}, true)).filter(
				(task) => !task.unchanged && !task.itemsDelta,
			);
		},
		enabled: Boolean(activeProjectId && activeSessionId),
		refetchInterval: (query) => {
			const held = query.state.data ?? [];
			if (!shouldPollSubagents(session.turnStatus, held)) return false;
			// Helpers of a chat on this computer never come through the hub: always polled.
			return desktopBridge()?.chats || held.some((task) => task.local)
				? SUBAGENT_POLL_MS
				: pollUnlessPushed(hubPushes, SUBAGENT_POLL_MS);
		},
	});
	// A helper opened, started, blocked or settled (its own turn too).
	useHubRead(
		agentPanelHubTopics(activeSessionId, agentTasks.data ?? []),
		() => void agentTasks.refetch({ cancelRefetch: false }),
		{ enabled: Boolean(activeProjectId && activeSessionId) },
	);
	// Background commands of the chat and its helpers, for the agents list.
	const backgroundChatIds = backgroundReadChatIds(
		activeSessionId,
		agentTasks.data ?? [],
	);
	const agentsWorking = shouldPollSubagents(
		session.turnStatus,
		agentTasks.data ?? [],
	);
	const backgroundCommands = useQuery({
		queryKey: chatSideKeys.background(activeSessionId, backgroundChatIds),
		queryFn: () =>
			readBackgroundCommandsFn({ data: { sessionIds: backgroundChatIds } }),
		enabled: Boolean(activeProjectId && backgroundChatIds.length),
		// A new helper changes the key; keep this chat's rows until it reads.
		placeholderData: (previous, previousQuery) =>
			previousQuery?.queryKey[1] === activeSessionId ? previous : undefined,
		refetchInterval: (query) =>
			pollUnlessPushed(
				hubPushes,
				backgroundPollMs({
					agentsWorking,
					running: Object.values(query.state.data ?? {}).reduce(
						(count, commands) => count + commands.length,
						0,
					),
				}),
			),
	});
	// A command started or exited, or a turn that records exits ended.
	useHubRead(
		backgroundCommandHubTopics(backgroundChatIds),
		() => void backgroundCommands.refetch({ cancelRefetch: false }),
		{ enabled: Boolean(activeProjectId && backgroundChatIds.length) },
	);
	// A chat this computer holds has no transcript on the server: its own
	// commands are read from its items, by the server read's rule.
	const backgroundHeldHere = Boolean(
		activeSessionId &&
			localEntries?.some(
				(entry) => entry.id === activeSessionId && !entry.movedToCloud,
			),
	);
	const backgroundRuns =
		backgroundHeldHere && activeSessionId
			? backgroundRunsOfHeldChat({
					chatId: activeSessionId,
					items: session.items,
					open: session.openCommands,
					server: backgroundCommands.data ?? {},
					now: Date.now(),
				})
			: backgroundRunsFromReadModel(backgroundCommands.data ?? {});
	// A helper's report or a background command's exit starts Main's next turn
	// on the server; the open chat listens for it (progressStreamWanted), and
	// for a stopped turn's settled transcript.
	const helpersWorking = (agentTasks.data ?? []).some(
		(task) => task.status === "working" || task.status === "waiting",
	);
	const backgroundRunning = backgroundRuns.some(
		(run) => run.status === "running",
	);
	const [wakeWatch, setWakeWatch] = useState<{
		readonly sessionId: string;
		readonly since: number;
	} | null>(null);
	const sideWork = useRef<{
		readonly sessionId: string | undefined;
		readonly active: boolean;
	}>({ sessionId: undefined, active: false });
	useEffect(() => {
		const active = helpersWorking || backgroundRunning;
		const previous = sideWork.current;
		sideWork.current = { sessionId: activeSessionId, active };
		if (
			activeSessionId &&
			previous.sessionId === activeSessionId &&
			previous.active &&
			!active
		)
			setWakeWatch({ sessionId: activeSessionId, since: Date.now() });
	}, [activeSessionId, helpersWorking, backgroundRunning]);
	const chatWaits = useChatWaits({
		sessionId: activeSessionId,
		heldHere: backgroundHeldHere,
		turnStatus: session.turnStatus,
		runs: backgroundRuns,
		helpers: agentTasks.data ?? [],
		// The turn it starts is not in the page yet: listen for it.
		onChange: () =>
			activeSessionId &&
			setWakeWatch({ sessionId: activeSessionId, since: Date.now() }),
		onCancelled: () => refetchOpenSession.current(),
	});
	useEffect(() => {
		if (!wakeWatch) return;
		const timer = window.setTimeout(() => setWakeWatch(null), WAKE_WATCH_MS);
		return () => window.clearTimeout(timer);
	}, [wakeWatch]);
	// The newest turn's pull request handoff, which finishes after the turn
	// shows as done: "Opening pull request…", then the pull request.
	const pullRequestHandoff = latestPullRequestHandoff(
		session.items,
		isTurnRunning(session.turnStatus),
		Date.now(),
	);
	const listenForProgress = progressStreamWanted({
		turnRunning: session.turnStatus === "running",
		helpersWorking,
		watchingForWake: !!wakeWatch && wakeWatch.sessionId === activeSessionId,
		openingPullRequest: pullRequestHandoff?.state === "opening",
		projectId: activeProjectId,
	});
	// The pull request arrived over the progress stream: the PR list and the
	// chat's row read it now instead of at their next refresh.
	const handedOffPullRequestUrl =
		pullRequestHandoff?.state === "opened" ? pullRequestHandoff.url : null;
	// biome-ignore lint/correctness/useExhaustiveDependencies: reads again only when a new pull request link arrives.
	useEffect(() => {
		if (!handedOffPullRequestUrl) return;
		void refetchPullRequests();
		void refetchChats();
	}, [handedOffPullRequestUrl]);
	const settledTurn = useRef<{
		readonly chatId?: string;
		readonly status: SessionTurnStatus;
	}>({ status: "idle" });
	useEffect(() => {
		const previous = settledTurn.current;
		settledTurn.current = {
			chatId: activeSessionId,
			status: session.turnStatus,
		};
		// A turn that just finished here settles its helpers, commands, PR and
		// title; opening an already finished chat reads nothing extra.
		if (
			activeSessionId &&
			previous.chatId === activeSessionId &&
			isTurnRunning(previous.status) &&
			(session.turnStatus === "completed" || session.turnStatus === "failed")
		) {
			void agentTasks.refetch();
			void backgroundCommands.refetch();
			void refetchPullRequests();
			void refetchChats();
		}
	}, [
		activeSessionId,
		session.turnStatus,
		agentTasks.refetch,
		backgroundCommands.refetch,
		refetchPullRequests,
		refetchChats,
	]);
	// A chat opened in the desktop app reads its helpers from the app's own store
	// (the page's first read came from the server and holds none of them).
	const refetchAgentTasks = agentTasks.refetch;
	// biome-ignore lint/correctness/useExhaustiveDependencies: once per opened chat.
	useEffect(() => {
		if (activeSessionId && desktopBridge()?.chats)
			void refetchAgentTasks({ cancelRefetch: false });
	}, [activeSessionId]);
	selectedSessionIdRef.current = activeSessionId;
	/** Starts this chat's desktop; ahead of a click, only on an existing machine. */
	const requestDesktop = useCallback(
		(ahead = false) => {
			const chatId = activeSessionId;
			// A computer's project has no cloud machine, so no desktop of one.
			if (!chatId || isLocalProjectId(selectedProject?.id)) return;
			if (desktopStartFor.current === chatId) {
				// A click during the quiet warm-up shows the start; the warm-up's
				// result lands, or a real start follows if it found no machine.
				if (!ahead) {
					desktopClickedWhileWarming.current = chatId;
					setDesktop({ status: "starting" });
				}
				return;
			}
			if (
				!desktopInspectorShouldStart({
					tabActive: true,
					projectId: selectedProject?.id,
					sessionId: activeSessionId,
					desktop,
					busy: desktopBusy,
				}) &&
				desktop.status !== "failed"
			) {
				return;
			}
			desktopStartFor.current = chatId;
			setDesktopBusy(true);
			// A warm-up ahead of a click runs quietly: nobody asked for the
			// desktop yet, so the panel keeps saying it is not running.
			if (!ahead) setDesktop({ status: "starting" });
			// A result belongs to the chat that asked; a chat opened since keeps its own.
			const stillOpen = () => selectedSessionIdRef.current === chatId;
			const data = { projectId: selectedProject?.id, sessionId: chatId };
			void (ahead ? prepareDesktop : startDesktop)({ data })
				.then((next) => {
					const clicked = desktopClickedWhileWarming.current === chatId;
					desktopClickedWhileWarming.current = null;
					if (clicked && next.status === "stopped")
						return startDesktop({ data });
					return next;
				})
				.then((next) => {
					if (stillOpen()) setDesktop(next);
				})
				.catch((cause) => {
					if (stillOpen())
						setDesktop({
							status: "failed",
							reason: publicFailureMessage(cause),
						});
				})
				.finally(() => {
					if (desktopStartFor.current === chatId)
						desktopStartFor.current = null;
					if (stillOpen()) setDesktopBusy(false);
				});
		},
		[
			activeSessionId,
			desktop,
			desktopBusy,
			selectedProject?.id,
			startDesktop,
			prepareDesktop,
		],
	);
	const requestDesktopRef = useRef(requestDesktop);
	requestDesktopRef.current = requestDesktop;
	useEffect(() => {
		// Another chat's desktop start never blocks this chat's.
		void activeSessionId;
		setDesktopBusy(false);
	}, [activeSessionId]);
	const composerBusy = composerBusyForOpenChat({
		openChatId: activeSessionId,
		busyChatIds,
	});
	// Only the commit remains after the answer: the sidebar row, tab title and
	// finish alert treat the open chat as settled (listed chats carry no such
	// signal, so a chat that is not open reads as running until the commit ends).
	const openTurnStatus = displayTurnStatus(session.items, session.turnStatus);
	const listedTitle = listedChatTitle(activeSessionId, {
		open: sidebarChats,
		projects: projectChats,
		local: localChatTitleMap,
	});
	const answered =
		personalChatCount > 1 ||
		(session.turnStatus === "completed" &&
			session.items.some((item) => item.kind === "agentMessage"));
	useEffect(() => {
		if (answered) noteFirstAnswer();
	}, [answered]);
	const followUpLayout =
		(loadingChatId !== null && loadingChatId === activeSessionId) ||
		sessionUsesFollowUpLayout({
			items: session.items,
			turnStatus: session.turnStatus,
			listedTitle,
		});
	// Read from the server's list, so the first paint already shows it.

	function sessionScope() {
		return {
			projectId: activeProjectId,
			harnessId,
			sessionId: activeSessionId,
		};
	}

	// A phone's drawer starts closed; back on a wide screen the pinned choice returns.
	useEffect(() => {
		setProjectsOpen(!compact && readSavedChoices().sidebarOpen);
	}, [compact]);

	useEffect(() => {
		if (compact) return;
		try {
			window.localStorage.setItem(
				SIDEBAR_PINNED_STORAGE_KEY,
				sidebarPinnedStorageValue(projectsOpen),
			);
		} catch {
			// The choice then holds for this page only.
		}
	}, [compact, projectsOpen]);

	useLayoutEffect(() => {
		showSidebarOpen(projectsOpen);
	}, [projectsOpen]);

	useEffect(() => {
		const params = new URLSearchParams(window.location.search);
		if (params.get("addProject") !== "1") return;
		setComposerDraft(true);
		setProjectPickerOpen(true);
		setProjectPickerAdding(true);
		params.delete("addProject");
		const query = params.toString();
		window.history.replaceState(
			{},
			"",
			`${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
		);
	}, []);

	// `/?chat=<id>` and `/?project=<id>&chat=<id>` (memory sources, GitHub
	// wake-ups): the server renders that chat open. The link leaves the
	// address bar; a chat the server could not open (not listed yet) opens
	// here once its project's list has it.
	const linkedProject = useRef(
		typeof window === "undefined"
			? null
			: new URLSearchParams(window.location.search).get("project"),
	);
	useEffect(() => {
		const id = linkedProject.current;
		if (!id || !projects.data?.some((project) => project.id === id)) return;
		linkedProject.current = null;
		withoutSearchParam("project");
		selectProject(id);
	});
	const linkedChat = useRef(
		typeof window === "undefined" ? null : chatIdInAddress(window.location),
	);
	useEffect(() => {
		const id = linkedChat.current;
		// The server's list names it, or this computer's own (an imported session
		// has no server record: a reload or a restart on its address showed an empty
		// new chat there, and the next message went nowhere). In a browser, a
		// computer's live list names its chats, as does a computer chat's own
		// address (a local-only chat): without them, a reload on a Mac chat's
		// address kept the link pending, and the address bar never followed
		// another chat opened after it.
		if (
			!id ||
			!(
				chatKnownHere(id, chats.data, localEntries, [
					...computerSidebar.rows.map((row) => row.chat),
					...[...computerSidebar.chats.values()].flat(),
				]) || computerChatDeviceId(id) !== null
			)
		)
			return;
		linkedChat.current = null;
		if (activeSessionId !== id) openChat(id);
	});

	// The open chat is in the address bar (`/thread/<id>`): a reload, a copied
	// link or a second tab opens the same chat, and Back returns to the one
	// before. The page's first chat replaces the entry; each switch adds one.
	// A full page of the sidebar (Issues, Pull requests, Memory) has its own
	// address the same way, over the chat's: a reload opens it again, and the
	// address's chat, if still waiting to open (a computer's list not in yet),
	// no longer opens over the person's click once it is known.
	const addressBarMirrored = useRef(false);
	useEffect(() => {
		if (fullPage) linkedChat.current = null;
		// A linked chat that has not opened yet keeps its link.
		if (linkedChat.current) return;
		const shownPage = pageInAddress(window.location);
		const shown = chatIdInAddress(window.location);
		if (
			shownPage === fullPage &&
			(fullPage || shown === (activeSessionId ?? null))
		) {
			addressBarMirrored.current = true;
			return;
		}
		const url = chatAddress(window.location, activeSessionId ?? null, fullPage);
		if (addressBarMirrored.current)
			window.history.pushState(window.history.state, "", url);
		else window.history.replaceState(window.history.state, "", url);
		addressBarMirrored.current = true;
	}, [activeSessionId, fullPage]);
	// Back and Forward between those entries open that chat (the router sees
	// the same page: only the search changed, so nothing reloads).
	const addressBarLatest = useRef({
		activeSessionId,
		openChat,
		showPage: (_page: WorkspacePage | null): void => undefined,
		knows: (_id: string): boolean => false,
	});
	addressBarLatest.current = {
		activeSessionId,
		openChat,
		showPage: (page) => {
			if (page === "memory") return openMemoryPage();
			setMemoryPageOpen(false);
			if (page) setWorkFocus(null);
			setWorkPage(page);
		},
		knows: (id) =>
			(chats.data ?? []).some((chat) => chat.id === id) ||
			projectChats.some((group) => group.chats.some((chat) => chat.id === id)),
	};
	useEffect(() => {
		const onPop = () => {
			const latest = addressBarLatest.current;
			const page = pageInAddress(window.location);
			// Back to a full page shows it again; back to a chat leaves it.
			latest.showPage(page);
			if (page) return;
			const id = chatIdInAddress(window.location);
			if (id && id !== latest.activeSessionId && latest.knows(id))
				latest.openChat(id);
		};
		window.addEventListener("popstate", onPop);
		return () => window.removeEventListener("popstate", onPop);
	}, []);

	// The project the open chat belongs to; the chat the server rendered open
	// stays open as the page hydrates.
	const chatsProjectId = useRef(activeProjectId);
	useEffect(() => {
		if (chatsProjectId.current === activeProjectId) return;
		chatsProjectId.current = activeProjectId;
		// Chat views stay cached by chat id: going back to another project's
		// chat shows it at once.
		setSelectedSessionId(undefined);
		setSelectedFilePath(undefined);
	}, [activeProjectId]);

	// The open chat moved from this computer to the cloud: the project the
	// server lists it under now. The page goes there with the next message, not
	// before: until then it shows what it holds, since the turn that made the
	// move ended on this computer and the cloud's copy has no end of it.
	const openChatMoved = Boolean(
		activeSessionId &&
			(chatMovedToCloud(activeSessionId) ||
				localEntries?.some(
					(entry) => entry.id === activeSessionId && entry.movedToCloud,
				)),
	);
	const movedTo =
		activeSessionId && openChatMoved
			? projectAfterMove({
					chatId: activeSessionId,
					openProjectId: activeProjectId,
					lists: (projects.data ?? []).map((project, index) => ({
						projectId: project.id,
						chatIds: (projectChatLists[index]?.data ?? []).map(
							(chat) => chat.id,
						),
					})),
				})
			: null;
	// What the server says about sending in it (sign-in, models, permission): the
	// page's own answer is from before the move. Its messages are not taken.
	const movedChatProject =
		movedTo ??
		(openChatMoved && chats.data?.some((chat) => chat.id === activeSessionId)
			? activeProjectId
			: undefined);
	const movedChatView = useQuery({
		queryKey: ["moved-chat-view", activeSessionId, movedChatProject, harnessId],
		enabled: Boolean(activeSessionId && movedChatProject),
		queryFn: () =>
			getCodexSession({
				data: {
					projectId: movedChatProject as string,
					harnessId,
					sessionId: activeSessionId as string,
				},
			}),
	});
	const movedView = movedChatView.data;
	useEffect(() => {
		if (!movedView) return;
		setSession((current) =>
			current.agentSessionId === movedView.agentSessionId
				? withSendFields(current, movedView)
				: current,
		);
	}, [movedView]);
	function followMovedChat(projectId: string) {
		// The project change above is this one: the chat stays open.
		chatsProjectId.current = projectId;
		setSelectedProjectId(projectId);
	}
	// A browser holds no copy of its own: the server's is the one to show, so it
	// goes there at once. The app waits for the next message, as above.
	const movedAway =
		movedTo && !localEntries?.some((entry) => entry.id === activeSessionId)
			? movedTo
			: null;
	useEffect(() => {
		if (!movedAway) return;
		chatsProjectId.current = movedAway;
		setSelectedProjectId(movedAway);
	}, [movedAway]);

	// Nothing open when the project's list arrives (or changes): its latest
	// chat opens, never its setup chat (chatOpenedWithProject). The setup
	// chat the background start creates, or its turn starting or asking for
	// something, never takes the screen from a new empty chat.
	useEffect(() => {
		if (
			// A chat is open, or opened since this render (a linked chat).
			selectedSessionIdRef.current ||
			selectedSessionId ||
			pendingNewChatRef.current ||
			creatingChatEpoch.current === sessionEpoch.current
		)
			return;
		const first = chatOpenedWithProject({ chats: chats.data, composerDraft });
		if (!first) return;
		setSelectedSessionId(first.id);
		chatHarnessRef.current.opened(first.id, undefined, chats.data);
		if (first.listedModelId) {
			setSession((current) => ({
				...current,
				agentSessionId: first.id,
				listedModelId: first.listedModelId ?? current.listedModelId,
			}));
		}
	}, [chats.data, composerDraft, selectedSessionId]);

	// The desktop's state shows in the right panel only: read it once the
	// panel is open, not on every chat or project switch.
	useEffect(() => {
		if (
			!activeProjectId ||
			isLocalProjectId(activeProjectId) ||
			!activeSessionId ||
			!firstChatRead ||
			!inspectorOpen
		)
			return;
		void loadDesktop({
			data: { projectId: activeProjectId, sessionId: activeSessionId },
		}).then((next) => {
			// Another chat opened meanwhile keeps its own desktop.
			if (selectedSessionIdRef.current !== activeSessionId) return;
			setDesktop((current) =>
				current.status === "starting" || current.status === "running"
					? current
					: next,
			);
			// Started while the panel is open, so Desktop is up by the time it
			// is clicked instead of starting then.
			if (next.status === "stopped") requestDesktopRef.current(true);
		});
	}, [
		loadDesktop,
		activeProjectId,
		activeSessionId,
		firstChatRead,
		inspectorOpen,
	]);

	// A desktop-use streak opens this panel on Desktop. Closing the sidebar
	// records that streak, so later frames of it stay closed; the next streak
	// (the desktop went idle, then the agent used it again) opens it.
	const desktopStreak = desktopStreakFollowed({
		streakId: desktopUseStreakId({
			turnStatus: session.turnStatus,
			items: session.items,
		}),
		onComputer: computerChat,
	});
	const desktopStreakRef = useRef(desktopStreak);
	desktopStreakRef.current = desktopStreak;
	const dismissedDesktopStreak = useRef(new Map<string, string>());
	const followedDesktopStreak = useRef<string | null>(null);
	const followedSessionId = useRef(activeSessionId);
	followedSessionId.current = activeSessionId;
	useEffect(() => {
		if (!desktopStreak || !activeProjectId || !activeSessionId) return;
		if (isLocalProjectId(activeProjectId)) return;
		const followKey = `${activeSessionId}\n${desktopStreak}`;
		// Once per streak: a later frame must not pull the panel back open,
		// and a re-run (a new desktop read) must not skip catching the desktop up.
		if (followedDesktopStreak.current !== followKey) {
			followedDesktopStreak.current = followKey;
			if (
				desktopSidebarShouldOpen({
					streakId: desktopStreak,
					dismissedStreakId:
						dismissedDesktopStreak.current.get(activeSessionId) ?? null,
				})
			) {
				setInspectorView("desktop");
				setInspectorOpen(true);
			}
		}
		let attempts = 0;
		let timer = 0;
		const refresh = () =>
			void loadDesktop({
				data: { projectId: activeProjectId, sessionId: activeSessionId },
			}).then((next) => {
				if (followedSessionId.current !== activeSessionId) return;
				if (next.status === "running") setDesktop(next);
				// The desktop may still be starting when the first tool call shows.
				else if (++attempts < 12) timer = window.setTimeout(refresh, 5_000);
			});
		refresh();
		return () => window.clearTimeout(timer);
	}, [desktopStreak, activeProjectId, activeSessionId, loadDesktop]);
	function toggleInspectorPanel() {
		setInspectorOpen((open) => {
			const streak = desktopStreakRef.current;
			const sessionId = followedSessionId.current;
			if (open && streak && sessionId)
				dismissedDesktopStreak.current.set(sessionId, streak);
			return !open;
		});
	}

	const pollSession =
		harnessLoginIsPending(session.connection) ||
		waitsOnComputer(session.items) ||
		isTurnRunning(session.turnStatus);
	const awaitingHeldDelivery =
		awaitedHeld !== null &&
		awaitedHeld.chatId === activeSessionId &&
		!messageDelivered(session.items, awaitedHeld.messageId);
	const sessionRead = useQuery({
		...sessionReconciliationQuery(
			{
				projectId: activeProjectId ?? "",
				sessionId: activeSessionId ?? "",
				harnessId: listedChatHarnessId(
					chats.data ?? [],
					activeSessionId ?? "",
					harnessId,
				),
			},
			sessionEpoch.current,
			readOpenChat,
		),
		enabled: Boolean(
			activeProjectId && activeSessionId && !composerDraft && !composerBusy,
		),
		// Progress arrives on the stream while it is open; polling stands in
		// only while it is not.
		refetchInterval: () =>
			sessionReadInterval({
				polling: pollSession,
				streamOpen:
					!!activeSessionId && progressStreamOpen.current === activeSessionId,
				pollMs: RUNNING_TURN_POLL_MS,
				awaitingHeldDelivery,
				// A chat on a computer: read often while a message waits or its turn runs.
				liveBusy: liveChatBusy(activeSessionId),
			}),
		// A hidden tab does not poll (each read is the whole transcript); coming
		// back to the tab reads once.
		refetchIntervalInBackground: false,
		refetchOnWindowFocus: true,
	});
	refetchOpenSession.current = () => void sessionRead.refetch();
	// The open chat turns out to be on a computer: the empty view the server gave
	// is not the chat. It is opening until the computer answers.
	useEffect(() => {
		const noted = (event: Event) => {
			const { chatId } = (event as CustomEvent<{ chatId: string }>).detail;
			if (
				chatId !== selectedSessionIdRef.current ||
				composerDraftRef.current ||
				currentSessionRef.current.items.length > 0
			)
				return;
			setLoadingChatId(chatId);
			refetchOpenSession.current();
		};
		window.addEventListener(COMPUTER_CHAT_NOTED, noted);
		return () => window.removeEventListener(COMPUTER_CHAT_NOTED, noted);
	}, []);
	// The blank-chat check (docs/diagnostics.md): a chat is selected and, for
	// three seconds, its view is not on the page (no transcript and no
	// composer, or a view that is not this chat's). Reported once per chat
	// (kind and last action only), and the chat is read again once.
	// A full page (Memory, Issues, Pull requests) stands in the chat's place: nothing to check.
	const blankChatId =
		memoryPageOpen || workPage || modPageKey ? undefined : activeSessionId;
	const blankLook = useRef({ chatId: blankChatId, viewIsChats: true });
	blankLook.current = {
		chatId: blankChatId,
		viewIsChats:
			!activeSessionId ||
			session.agentSessionId === activeSessionId ||
			loadingChatId === activeSessionId,
	};
	useEffect(() => {
		const watch = createBlankChatWatch();
		const timer = window.setInterval(() => {
			const blank = watch.look(
				{ ...blankLook.current, ...chatViewMounted() },
				Date.now(),
			);
			if (!blank) return;
			reportBlankChat(
				chatKindOf(
					localEntriesRef.current?.find((entry) => entry.id === blank),
				),
			);
			refetchOpenSession.current();
		}, 1000);
		return () => window.clearInterval(timer);
	}, []);
	// The chat the server rendered open is empty there when this computer holds
	// it (its content stays here): read it from the app's own store now.
	// The app says its store is open a moment after the page starts: the first
	// read of the open chat went to the server (empty for such a chat), so it is
	// read again once the store answers. So is a chat clicked before then; a read
	// of it still under way went to the server too, and its answer is dropped.
	const localStoreOpen = useLocalFirstActive();
	useEffect(() => {
		if (!localStoreOpen) return;
		let live = true;
		let retry = 0;
		const look = async (tries: number) => {
			const entries = await readLocalChatEntries().catch(() => null);
			// The store is open but busy: it cannot say yet which chats it holds.
			if (live && !entries && tries < STORE_LIST_TRIES)
				retry = window.setTimeout(() => void look(tries + 1), 250);
			const chatId = selectedSessionIdRef.current;
			if (
				!live ||
				!chatId ||
				composerDraftRef.current ||
				!localChatHeldWhole(entries, chatId)
			)
				return;
			if (currentSessionRef.current.items.length === 0)
				setLoadingChatId(chatId);
			viewReads.current.delete(chatId);
			sessionDeltaReader.outdated(chatId);
			refetchOpenSession.current();
		};
		void look(0);
		return () => {
			live = false;
			window.clearTimeout(retry);
		};
	}, [localStoreOpen, sessionDeltaReader]);
	useEffect(() => {
		if (sessionRead.isFetched) setFirstChatRead(true);
	}, [sessionRead.isFetched]);
	// The browser's saved copy of a switched-to chat shows at once; until the
	// server's read lands, what it says is working may be old.
	const refreshingChat = chatIsRefreshing({
		shown: Boolean(activeSessionId) && session.items.length > 0,
		firstReadPending: sessionRead.isPending,
		reading: sessionRead.fetchStatus === "fetching",
	});
	// Speed reports (web-vitals.ts): a switched-to chat shows its transcript,
	// or its empty view once read; a sent message gets the agent's first output.
	const switchedChatShown =
		Boolean(activeSessionId) &&
		session.agentSessionId === activeSessionId &&
		(session.items.length > 0 || sessionRead.isFetched);
	useEffect(() => {
		if (switchedChatShown && activeSessionId) finishInteraction("chat_switch");
	}, [switchedChatShown, activeSessionId]);
	useEffect(() => {
		const sent = interactionTag("first_token");
		if (sent && replyStartedAfter(session.items, sent))
			finishInteraction("first_token");
	}, [session.items]);
	// Once the open chat has shown, the project's latest chats are read two
	// at a time, so switching to one shows its transcript at once.
	const latestChatIds = sessionRead.data
		? (chats.data ?? []).map((chat) => chat.id).join(",")
		: "";
	useEffect(() => {
		if (!latestChatIds) return;
		const queue = chatsToReadAhead({
			chats: latestChatIds.split(",").map((id) => ({ id })),
			openChatId: activeSessionId,
			heldChatIds: new Set([
				...[...sessionViews.current.keys()].filter(
					(id) => !restoredChats.current.has(id),
				),
				...viewReads.current.keys(),
			]),
		});
		let stopped = false;
		const next = async (): Promise<void> => {
			const id = queue.shift();
			if (stopped || !id) return;
			readAheadRef.current(id);
			await viewReads.current.get(id);
			return next();
		};
		const timer = window.setTimeout(() => {
			void next();
			void next();
		}, READ_AHEAD_DELAY_MS);
		return () => {
			stopped = true;
			window.clearTimeout(timer);
		};
	}, [latestChatIds, activeSessionId]);
	// Then each other project's latest chat, one at a time: switching
	// projects opens it from the held view instead of waiting for a read.
	const otherProjectsLatest = sessionRead.data
		? projectChats
				.filter(({ project }) => project.id !== activeProjectId)
				.map(({ chats }) => chats[0]?.id ?? "")
				.join(",")
		: "";
	// biome-ignore lint/correctness/useExhaustiveDependencies: keyed by the listed ids; the lists are read when the timer fires.
	useEffect(() => {
		if (!otherProjectsLatest) return;
		let stopped = false;
		const timer = window.setTimeout(async () => {
			for (const { project } of projectChats)
				if (project.id !== activeProjectId)
					readAheadProjectStatus(queryClient, project.id);
			const queue = projectsLatestChatsToReadAhead({
				projects: projectChats.map(({ project, chats }) => ({
					projectId: project.id,
					chats,
				})),
				openProjectId: activeProjectId,
				heldChatIds: new Set([
					...[...sessionViews.current.keys()].filter(
						(id) => !restoredChats.current.has(id),
					),
					...viewReads.current.keys(),
				]),
			});
			for (const id of queue) {
				if (stopped) return;
				readAheadRef.current(id);
				await viewReads.current.get(id);
			}
		}, PROJECTS_READ_AHEAD_DELAY_MS);
		return () => {
			stopped = true;
			window.clearTimeout(timer);
		};
	}, [otherProjectsLatest, activeProjectId]);
	// The Memory page reads a git snapshot (about a second); read it once the
	// page has settled, and the workspace tools' code, so each opens at once.
	const pageSettled = Boolean(sessionRead.data) || !activeSessionId;
	const settledPrefetch = useRef(false);
	useEffect(() => {
		if (!pageSettled || settledPrefetch.current) return;
		const timer = window.setTimeout(() => {
			settledPrefetch.current = true;
			prefetchMemoryPage(queryClient);
			void loadMemoryPageView().catch(() => undefined);
			preloadWorkspaceTools();
		}, PAGE_SETTLED_PREFETCH_MS);
		return () => window.clearTimeout(timer);
	}, [pageSettled, queryClient]);
	// The save hook commits shortly after a turn completes and records its
	// marker on the chat; read the chat again so it shows without a reload.
	const memoryInChat = session.items.some(
		(item) => item.kind === "userMessage" && item.memory,
	);
	const lastTurnStatus = useRef(session.turnStatus);
	useEffect(() => {
		const was = lastTurnStatus.current;
		lastTurnStatus.current = session.turnStatus;
		if (
			!memoryInChat ||
			!isTurnRunning(was) ||
			session.turnStatus !== "completed"
		)
			return;
		const timers = MEMORY_SAVE_RECHECK_MS.map((delay) =>
			window.setTimeout(() => void sessionRead.refetch(), delay),
		);
		return () => {
			for (const timer of timers) window.clearTimeout(timer);
		};
	}, [session.turnStatus, memoryInChat, sessionRead.refetch]);
	const readMemory = useServerFn(readMemoryFn);
	const undoMemoryLine = useServerFn(undoMemoryLineFn);
	const savedMemoryShown = session.items.some(
		(item) => item.kind === "memorySave",
	);
	const memoryFiles = useQuery({
		queryKey: ["memory"],
		queryFn: () => readMemory(),
		enabled: savedMemoryShown,
	});
	const memoryActions: MemoryMarkerActions = {
		onOpenMemory: (path) => {
			setMemoryFocus({ path });
			setMemoryView("files");
			setWorkPage(null);
			setMemoryPageOpen(true);
		},
		onOpenChat: (chatId) => {
			if (!sidebarChats.some((chat) => chat.id === chatId)) return false;
			openChat(chatId);
			return true;
		},
		holds: (line) => {
			const files = memoryFiles.data?.files;
			if (!files) return undefined;
			return memoryHoldsLine(
				Object.fromEntries(files.map((file) => [file.path, file.content])),
				line,
			);
		},
		onUndo: async (line) => {
			const result = await undoMemoryLine({ data: line });
			await queryClient.invalidateQueries({ queryKey: ["memory"] });
			return result;
		},
	};
	useEffect(() => {
		if (sessionRead.data)
			applySessionViewRef.current(
				sessionRead.data.epoch,
				sessionRead.data.view,
			);
	}, [sessionRead.data]);

	// A ChatGPT sign-in is per user, not per chat: poll it even from a new-chat
	// draft, then load the now-connected models and send state.
	const pollLogin = useServerFn(pollCodexLogin);
	const handledLogin = useRef<object | null>(null);
	const codexLogin = useQuery({
		queryKey: ["codex-device-login"],
		queryFn: () => pollLogin({ data: {} }),
		enabled:
			session.connection.status === "awaiting_device_code" &&
			session.connection.provider === "codex",
		refetchInterval: 3_000,
		refetchIntervalInBackground: true,
		gcTime: 0,
	});
	useEffect(() => {
		const login = codexLogin.data;
		if (!login || login.status === "pending") return;
		setSession((current) =>
			current.connection.status !== "awaiting_device_code"
				? current
				: {
						...current,
						connection:
							login.status === "failed"
								? {
										status: "failed",
										provider: "codex",
										message: login.message,
									}
								: login.status === "connected"
									? {
											status: "authenticated",
											provider: "codex",
											authMode: "chatgpt",
											planType: null,
											email: null,
										}
									: { status: "disconnected" },
					},
		);
		// A cached result is seen again when the open chat changes; act on it once.
		const pending =
			handledLogin.current === login ? null : pendingSendRef.current;
		handledLogin.current = login;
		if (login.status !== "connected") {
			// No sign-in, so nothing is sent; the composer gets the message back.
			if (pending) abandonSendRef.current(pending, null);
			return;
		}
		void queryClient.invalidateQueries({ queryKey: ["agent-model-catalog"] });
		void getCodexSession({
			data: {
				projectId: activeProjectId ?? undefined,
				sessionId: activeSessionId ?? undefined,
				harnessId: "codex",
			},
		})
			.then((next) => {
				setSession((current) => ({
					...current,
					connection: next.connection,
					models: next.models,
					canSend: next.canSend,
				}));
				return next;
			})
			.catch(() => currentSessionRef.current)
			.then((next) => {
				// Signed in: now send the message that asked for the sign-in.
				if (pending && pendingSendRef.current === pending)
					void deliverSendRef.current(pending, next);
			});
	}, [codexLogin.data, activeProjectId, activeSessionId, queryClient]);

	const pageRestores = usePageRestores();
	// A turn on this computer shows its items as the runner makes them (the
	// desktop app's own bridge only), ahead of the server's write, push and
	// read; the server's next snapshot replaces them. The newest event is
	// kept, so one that arrives before the send's own answer (a turn claimed
	// at once) is shown as soon as the chat is open and running.
	const pageTurnRunning = useRef(false);
	pageTurnRunning.current = session.turnStatus === "running";
	const localProgress = useRef<LocalTurnProgress | null>(null);
	const showLocalProgress = useCallback(() => {
		const event = localProgress.current;
		if (!event || event.sessionId !== selectedSessionIdRef.current) return;
		setSession((current) => {
			if (current.turnStatus !== "running") return current;
			const merged = mergeLocalTurnItems(current.items, event.items);
			return merged ? { ...current, items: [...merged] } : current;
		});
	}, []);
	useEffect(() => {
		const listen = desktopBridge()?.local?.onTurnProgress;
		if (!listen) return;
		return listen((raw) => {
			const event = parseLocalTurnProgress(raw);
			if (!event) return;
			// A send that did not start, or a waiting message that can no longer start: say so, and
			// re-read the open chat so its "Queued" line goes.
			if (event.refused) {
				toast(event.refused.message);
				const dropped = event.refused.messageId;
				if (dropped && event.sessionId === selectedSessionIdRef.current) {
					// The message never started: its line goes (it would otherwise stay shown as sent).
					sendsRef.current = sendsRef.current.filter(
						(send) => send.id !== dropped,
					);
					setSession((current) =>
						sessionWithoutFailedSend(current, dropped, current.turnStatus),
					);
				}
				if (event.sessionId === selectedSessionIdRef.current)
					refetchOpenSession.current();
				return;
			}
			if (event.suggestion) {
				noteLocalSuggestion(event.suggestion);
				return;
			}
			noteLocalTurn(event.sessionId, event.settled ? "ended" : "running");
			if (event.settled) sessionDeltaReader.turnEnded(event.sessionId);
			localProgress.current = event;
			showLocalProgress();
			// The open chat's turn ended here: it leaves Working now, not at the
			// next read (a message sent meanwhile was shown waiting behind it, and
			// stopping that message's turn left the chat Working for good).
			if (event.settled && event.sessionId === selectedSessionIdRef.current) {
				setSession((current) => {
					const settled = viewSettledByLocalTurn(current, event);
					return settled ? { ...current, ...settled } : current;
				});
				refetchOpenSession.current();
			}
			// A turn the computer started by itself (a waiting message, after a
			// Stop too) that the page does not show yet.
			else if (
				event.sessionId === selectedSessionIdRef.current &&
				!pageTurnRunning.current
			)
				refetchOpenSession.current();
		});
	}, [showLocalProgress, sessionDeltaReader]);
	// A runner that restarted after a crash never ends the turn it was running:
	// the open chat is read again when the computer's status changes.
	useEffect(
		() =>
			rereadOnComputerStatus(
				desktopBridge()?.local,
				() => pageTurnRunning.current,
				() => {
					refetchOpenSession.current();
					// The server's copy of the turn settles a little later (or never, for a
					// chat only this computer holds): this computer's own store already
					// says it ended.
					const chatId = selectedSessionIdRef.current;
					if (!chatId) return;
					void readLocalChatPage(chatId).then((store) => {
						if (!store) return;
						setSession((current) =>
							current.agentSessionId === chatId &&
							computerSaysTurnEnded({
								current,
								store,
								sends: sendsRef.current,
							})
								? { ...current, turnStatus: "failed" }
								: current,
						);
					});
				},
			),
		[],
	);
	// biome-ignore lint/correctness/useExhaustiveDependencies: re-shown when the open chat, its status or its items change.
	useEffect(() => {
		showLocalProgress();
	}, [
		activeSessionId,
		session.turnStatus,
		session.items.length,
		showLocalProgress,
	]);
	// The live connection (a WebSocket when the server offers it, else the
	// event stream) reconnects by itself with backoff, without telling the user.
	// biome-ignore lint/correctness/useExhaustiveDependencies: a page back from the back/forward cache reopens the connection.
	useEffect(() => {
		if (!activeProjectId || !activeSessionId || !listenForProgress) return;
		const epoch = sessionEpoch.current;
		let lastRevision = "";
		// A running Claude Code turn's text its step has not published yet,
		// shown after the published items until a snapshot carries it.
		let previews: LivePreviews = [];
		const onPreview = (preview: LivePreviewMessage) => {
			if (
				epoch !== sessionEpoch.current ||
				selectedSessionIdRef.current !== activeSessionId ||
				currentSessionRef.current.turnStatus !== "running"
			)
				return;
			const kept = addLivePreviews(previews, preview);
			if (kept === previews) return;
			const added = kept.slice(previews.length);
			previews = kept;
			setSession((current) =>
				current.turnStatus === "running"
					? { ...current, items: withLivePreviews(current.items, added) }
					: current,
			);
		};
		const onProgress = (revision: string, received: unknown) => {
			if (
				epoch !== sessionEpoch.current ||
				selectedSessionIdRef.current !== activeSessionId
			)
				return;
			if (revision && revision === lastRevision) return;
			const progress = received as SessionProgress | null;
			if (
				progress?.sessionId !== activeSessionId ||
				!Array.isArray(progress.items)
			)
				return;
			// A snapshot holds the chat's last turns; older ones shown stay above.
			const page = progressPage(progress);
			const shown = (current: PublicCodexSession) =>
				withEarlierPages(current, {
					agentSessionId: activeSessionId,
					...page,
				});
			// A view that missed more turns than a snapshot carries reads the chat again.
			if (snapshotLeavesGap(currentSessionRef.current.items, page)) {
				refetchOpenSession.current();
				return;
			}
			const incoming = shown(currentSessionRef.current);
			if (!progressMatchesTurn(currentSessionRef.current.items, incoming.items))
				return;
			if (
				progressRevivesStoppedTurn({
					stopRequested: stopRequestedFor.current === activeSessionId,
					current: currentSessionRef.current.items,
					next: incoming.items,
					nextStatus: progress.turnStatus,
				})
			)
				return;
			lastRevision = revision;
			liveProgress.current = {
				sessionId: activeSessionId,
				receivedAt: Date.now(),
			};
			// The step published what was previewed (its items replace the
			// previews), or the turn is over.
			previews =
				progress.turnStatus === "running"
					? pendingLivePreviews(incoming.items, previews)
					: [];
			const stillPreviewed = previews;
			const ended = liveProgress.current;
			const nextStarts = (current: PublicCodexSession) =>
				nextMessageStarts({
					shown: current.turnStatus,
					said: progress.turnStatus,
					current: current.items,
					next: shown(current).items,
					sends: sendsRef.current,
					stopRequested: stopRequestedFor.current === activeSessionId,
				});
			// A next turn nobody hears of in time never started: the chat is idle.
			if (nextStarts(currentSessionRef.current))
				window.setTimeout(() => {
					if (epoch !== sessionEpoch.current || liveProgress.current !== ended)
						return;
					setSession((current) =>
						current.turnStatus === "running"
							? { ...current, turnStatus: progress.turnStatus }
							: current,
					);
				}, NEXT_MESSAGE_STARTS_MS);
			setSession((current) => {
				const next = shown(current);
				if (!progressMatchesTurn(current.items, next.items)) return current;
				const stands =
					nextStarts(current) ||
					computerTurnStands({
						computerTurnRuns: computerTurn(activeSessionId) === "running",
						shown: current.turnStatus,
						said: progress.turnStatus,
						stopRequested: stopRequestedFor.current === activeSessionId,
					});
				const updated = {
					...current,
					items: itemsWithProgress(
						current.items,
						withLivePreviews(next.items, stillPreviewed),
					),
					hasOlderItems: next.hasOlderItems,
					turnStatus: stands ? current.turnStatus : progress.turnStatus,
					turnPhase: turnPhaseOf(progress),
					usage: progress.usage ?? current.usage,
				};
				// A long run read at its end holds its latest pages, not every item since it opened.
				return readerAtEnd.current ? withoutDistantPages(updated) : updated;
			});
			if (
				progress.turnStatus === "completed" ||
				progress.turnStatus === "failed"
			) {
				// The turn's last rows, as a delta over the held view (one read per
				// chat at a time: a poll already running reads once more).
				sessionDeltaReader.turnEnded(activeSessionId);
				refetchOpenSession.current();
			}
		};
		const close = openLiveProgress({
			projectId: activeProjectId,
			sessionId: activeSessionId,
			onProgress,
			onPreview,
			onOpen: () => {
				progressStreamOpen.current = activeSessionId;
			},
			onDrop: () => {
				liveProgress.current = null;
				// Polling stands in until the connection is back.
				if (progressStreamOpen.current === activeSessionId) {
					progressStreamOpen.current = null;
					refetchOpenSession.current();
				}
			},
		});
		return closeOnPageHide(() => {
			close();
			liveProgress.current = null;
			if (progressStreamOpen.current === activeSessionId)
				progressStreamOpen.current = null;
		});
	}, [
		activeProjectId,
		activeSessionId,
		listenForProgress,
		harnessId,
		pageRestores,
	]);

	// The user's hub socket delivers (see openUserHub); background chats are polled until then.
	const hubOpen = hubConnection.open;
	const backgroundIds = backgroundTurnPollChatIds({
		chats: sidebarChats,
		openChatId: activeSessionId,
		busyChatIds,
	});
	keepViewIds.current = backgroundIds;
	// Each running chat in the background is read as deltas over its last
	// view (a whole page once, then only the rows written since), not a whole
	// page every few seconds: those whole reads were most of the database's
	// egress.
	const backgroundReads = useQueries({
		queries: backgroundIds.map((sessionId) => ({
			...sessionReconciliationQuery(
				{
					projectId: activeProjectId ?? "",
					sessionId,
					harnessId: listedChatHarnessId(sidebarChats, sessionId, harnessId),
				},
				0,
				// Not readOpenChat: a read made ahead of a click carries no delta
				// token, and taking it over would leave every poll a whole read.
				(selection) => sessionDeltaReader.read(selection),
			),
			enabled: Boolean(activeProjectId),
			// While the user's hub pushes turn changes, a chat is read only when
			// its turn changes; without it (closed, not offered) they are polled.
			refetchInterval: backgroundTurnPollIntervalMs(hubOpen),
			refetchIntervalInBackground: false,
		})),
	});
	// A pushed list change (thread created, renamed, archived, started,
	// settled, needs you; a project added) reads exactly the lists it names;
	// a reconnect or a skipped event version reads them all.
	useEffect(() => followListChanges(userHubStore, queryClient), [queryClient]);
	// A gap in the hub's events (or a reconnect): the open chat may have missed
	// a wake's turn too, so it reads once as well.
	useEffect(
		() =>
			userHubStore.watch((change) => {
				if (openChatReadOn(change, selectedSessionIdRef.current))
					refetchOpenSession.current();
			}),
		[],
	);
	const hubSeenWholeMap = useRef(false);
	const onHubState = useRef<(message: HubStateMessage) => void>(() => {});
	onHubState.current = (message) => {
		userHubStore.receive(message, Date.now(), BUILD_ID);
		// A status or wake change while a send is unconfirmed: read the chat now.
		sendConfirmer.current.readNow();
		const { reads, refreshList, readOpenChat } = hubReadsToMake({
			message,
			sidebarStatuses: new Map(
				sidebarChats.map((chat) => [chat.id, chat.turnStatus]),
			),
			backgroundChatIds: backgroundIds,
			openChatId: activeSessionId,
			openChatStatus: currentSessionRef.current.turnStatus,
		});
		for (const id of reads)
			void backgroundReads[backgroundIds.indexOf(id)]?.refetch();
		// A turn a wake started in the open chat: read it, and its stream opens.
		if (readOpenChat) refetchOpenSession.current();
		// A reconnect also reads the chat list once: a turn may have started
		// or a chat appeared while no socket listened.
		const reconnected = message.full === true && hubSeenWholeMap.current;
		if (message.full) hubSeenWholeMap.current = true;
		if (refreshList || reconnected) void refetchChats();
	};
	// A page hidden for navigation closes the hub socket (it stays eligible for
	// the back/forward cache). If the page then carries on (no restore event),
	// the socket reopens when the person is back, never staying closed.
	const [hubEpoch, setHubEpoch] = useState(0);
	// biome-ignore lint/correctness/useExhaustiveDependencies: reopened when a page restored from the back/forward cache shows again.
	useEffect(() => {
		if (!userHub || diagnosticSwitchOn("nolive")) return;
		let hiddenForNavigation = false;
		const reopen = () => {
			if (!hiddenForNavigation) return;
			hiddenForNavigation = false;
			setHubEpoch((epoch) => epoch + 1);
		};
		const onVisibility = () => {
			if (document.visibilityState === "visible") reopen();
		};
		const markHidden = () => {
			hiddenForNavigation = true;
		};
		window.addEventListener("pagehide", markHidden);
		window.addEventListener("pageshow", reopen);
		window.addEventListener("focus", reopen);
		window.addEventListener("online", reopen);
		document.addEventListener("visibilitychange", onVisibility);
		const hub = openUserHub({
			onState: (message) => onHubState.current(message),
			onOpen: () => userHubStore.setOpen(true),
			onDrop: () => userHubStore.setOpen(false),
		});
		userHubStore.setRetry(hub.retryNow);
		const stopClosing = closeOnPageHide(() => {
			hub();
			userHubStore.setOpen(false);
		});
		return () => {
			window.removeEventListener("pagehide", markHidden);
			window.removeEventListener("pageshow", reopen);
			window.removeEventListener("focus", reopen);
			window.removeEventListener("online", reopen);
			document.removeEventListener("visibilitychange", onVisibility);
			userHubStore.setRetry(null);
			stopClosing();
		};
	}, [userHub, pageRestores, hubEpoch]);
	const appliedBackgroundReads = useRef(new WeakSet<object>());
	useEffect(() => {
		for (const result of backgroundReads) {
			if (!result.data || appliedBackgroundReads.current.has(result.data))
				continue;
			appliedBackgroundReads.current.add(result.data);
			const next = result.data.view;
			const wasRunning = listedChatTurnStatus(
				sidebarChats,
				next.agentSessionId ?? "",
			);
			rememberSessionView(next);
			if (isTurnRunning(wasRunning) && !isTurnRunning(next.turnStatus))
				void refetchChats();
		}
	}, [backgroundReads, sidebarChats, rememberSessionView, refetchChats]);

	// An import started in onboarding or Settings that finishes meanwhile.
	useImportFinishAlert();
	// New coding sessions on this computer appear by themselves (the desktop app, after a first import).
	useSessionSyncNudges();
	// Every project's threads and this computer's own, each once: the person
	// waits on all of them, not only the project that is open.
	const watchedChats = [
		...new Map(
			[
				...localRows.map((row) => row.chat),
				...computerSidebar.rows.map((row) => row.chat),
				...sidebarChats,
				...projectChats.flatMap((group) => group.chats),
			].map((chat) => [chat.id, chat]),
		).values(),
	];
	useTurnFinishAlerts(
		watchedChats.map((chat) => ({
			id: chat.id,
			title: chat.title,
			running: sidebarChatIsRunning({
				chatId: chat.id,
				turnStatus: chat.turnStatus,
				busyChatIds,
				openChatId: activeSessionId,
				openTurnStatus,
			}),
			turnStatus:
				chat.id === activeSessionId ? openTurnStatus : chat.turnStatus,
			// The open transcript knows before the list is read again.
			waitingOn:
				chat.id === activeSessionId && session.items.length
					? chatWaitingOn(session.items, openTurnStatus)
					: chat.waitingOn,
			role: chat.role ?? chat.chatRole,
			updatedAt: chat.updatedAt,
			open: chat.id === activeSessionId,
			sending: busyChatIds.includes(chat.id),
			sends: sendsByChat.current.get(chat.id) ?? 0,
		})),
		// In its own project; a folder's thread has none.
		(id) => {
			if (!openMemoryChat(id)) openChat(id);
		},
		settingsOpen || fullPage || modPageKey || composerDraft
			? null
			: (activeSessionId ?? null),
	);

	// The open project's environment; WorkspaceStatus polls it while it is set up.
	const projectSetup = useQuery({
		...workspaceStatusQuery(selectedProject?.id ?? ""),
		enabled:
			Boolean(selectedProject?.id) && !isLocalProjectId(selectedProject?.id),
		// Catch-all: a setup change nobody signalled shows within a minute.
		refetchInterval: diagnosticSwitchOn("nolive") ? false : sidebarRevalidateMs,
		refetchOnWindowFocus: refetchOnFocusUnlessPushed,
	});
	const projectSetupStatus = projectSetup.data?.status;
	// A new project's setup runs in its own chat, started by the server
	// (project-setup-background.ts); the person's chat says it need not wait.
	const setupState = {
		workspace: setupWorkspaceOf(selectedProject, projectSetup.data),
		setupChat: projectSetupChat(chats.data),
		openChatId: activeSessionId,
	};
	const setupPlaceholder = setupComposerPlaceholder(setupState);
	const setupLine = setupIndicator(setupState);
	const setupLineChatId = setupLine?.chatId;
	const setupIndicatorShown =
		setupLine && selectedProject
			? {
					projectId: selectedProject.id,
					kind: setupLine.kind,
					text: setupLine.text,
					action: setupLine.action,
					...(setupLineChatId
						? { onOpen: () => openChat(setupLineChatId) }
						: {}),
				}
			: null;
	setupChatIdRef.current = setupState.setupChat?.id;
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs as the setup status changes; the held send carries its own scope.
	useEffect(() => {
		const held = heldForSetupRef.current;
		if (!held) return;
		// Another project's status says nothing about this message.
		if (held.scope.projectId !== selectedProject?.id) return;
		// Held only while the project had no environment record: a task goes
		// once there is one; the setup request waits for the environment (a
		// failed setup keeps it held with its actions).
		if (!heldSendReleases(projectSetupStatus, held)) return;
		heldForSetupRef.current = null;
		setHeldForSetup(new Set());
		setHeldMessage(null);
		if (session.connection.status === "authenticated")
			void deliverSend(
				held,
				held.startsNewChat ? { ...session, agentSessionId: null } : session,
			);
		else void connectThenSend(held);
	}, [projectSetupStatus, selectedProject?.id]);

	// The setup a turn saved (save_project_environment) shows without a reload.
	const previousTurnStatus = useRef(session.turnStatus);
	useEffect(() => {
		const was = previousTurnStatus.current;
		previousTurnStatus.current = session.turnStatus;
		if (was !== "running" || session.turnStatus === "running") return;
		const projectId = selectedProject?.id;
		if (!projectId) return;
		void queryClient.invalidateQueries({
			queryKey: workspaceStatusQuery(projectId).queryKey,
		});
		void queryClient.invalidateQueries({
			queryKey: environmentQueryKey(projectId),
		});
	}, [queryClient, selectedProject?.id, session.turnStatus]);

	const heldSetup = useMutation({
		mutationFn: (mode: WorkspaceRetryMode) => {
			const workspaceId = projectSetup.data?.id;
			if (!workspaceId) throw new Error("The project is loading.");
			return retryWorkspace({ workspaceId, mode });
		},
		onSuccess: () => {
			const projectId = selectedProject?.id;
			if (!projectId) return;
			void projectSetup.refetch();
			void queryClient.invalidateQueries({
				queryKey: environmentProgressQuery(projectId).queryKey,
			});
		},
		onError: (cause) => toast.error(publicFailureMessage(cause)),
	});
	/** Takes back a message still waiting in the open chat (queued, or held for setup). */
	/**
	 * A server function's answer to an action on the open chat (a waiting
	 * message's Remove, Edit or Send): applied only when it is that chat's own
	 * view (action-answer.ts). The empty draft the server answers for a chat
	 * only this computer holds never replaces the chat: it is read again.
	 */
	function applyActionAnswer(
		epoch: number,
		chatId: string | undefined,
		next: PublicCodexSession,
	) {
		settleActionAnswer({
			openChatId: chatId,
			answer: next,
			apply: (view) => applySessionView(epoch, view),
			reread: () => {
				if (epoch === sessionEpoch.current) refetchOpenSession.current();
			},
		});
	}

	function removeQueuedMessage(messageId: string) {
		noteUiAction("queued-remove");
		const epoch = sessionEpoch.current;
		const chatId = activeSessionId;
		const scope = sessionScope();
		const index = session.items.findIndex((item) => item.id === messageId);
		const removed = session.items[index];
		const send = sendsRef.current.find((one) => one.id === messageId);
		removedQueued.current.add(messageId);
		sendsRef.current = sendsRef.current.filter((one) => one !== send);
		setSession((current) => ({
			...current,
			items: current.items.filter((item) => item.id !== messageId),
		}));
		// A message this computer keeps in its own queue is taken back here (the
		// server holds no queue for it); any other is the server's to remove.
		void (
			chatId
				? removeQueuedOnThisComputer(chatId, messageId)
				: Promise.resolve("not-here" as const)
		)
			.then((here) => {
				if (here === "kept")
					throw new Error("Update the app to remove a waiting message.");
				if (here === "removed") {
					if (epoch === sessionEpoch.current) refetchOpenSession.current();
					return;
				}
				return removeQueued({ data: { ...scope, messageId } }).then((next) =>
					applyActionAnswer(epoch, chatId, next),
				);
			})
			.catch((cause) => {
				toast.error(publicFailureMessage(cause));
				removedQueued.current.delete(messageId);
				if (send) sendsRef.current = [...sendsRef.current, send];
				// Put the queued message back where it was, in the same chat.
				if (!removed || epoch !== sessionEpoch.current) return;
				setSession((current) =>
					current.items.some((item) => item.id === messageId)
						? current
						: {
								...current,
								items: [
									...current.items.slice(0, index),
									removed,
									...current.items.slice(index),
								],
							},
				);
			});
	}

	/** Rewrites a waiting message; `environmentSetup` makes a held one a setup chat's request. */
	function editQueuedMessage(
		messageId: string,
		text: string,
		environmentSetup = false,
	) {
		noteUiAction("queued-edit");
		const epoch = sessionEpoch.current;
		const chatId = activeSessionId;
		const previous = session.items.find((item) => item.id === messageId);
		setSession((current) => ({
			...current,
			items: current.items.map((item) =>
				item.kind === "userMessage" && item.id === messageId
					? { ...item, text }
					: item,
			),
		}));
		const scope = sessionScope();
		// A message a computer keeps in its own queue is rewritten there.
		return changeQueuedOnComputer(chatId, { act: "edit", messageId, text })
			.then((there) => {
				if (there) {
					if (epoch === sessionEpoch.current) refetchOpenSession.current();
					return;
				}
				return updateQueued({
					data: {
						...scope,
						messageId,
						text,
						...(environmentSetup ? { environmentSetup: true } : {}),
					},
				}).then((next) => applyActionAnswer(epoch, chatId, next));
			})
			.catch((cause) => {
				toast.error(publicFailureMessage(cause));
				if (!previous || epoch !== sessionEpoch.current) return;
				setSession((current) => ({
					...current,
					items: current.items.map((item) =>
						item.id === messageId ? previous : item,
					),
				}));
			});
	}

	// The open chat's message held for setup, as the server stores it: it
	// shows after a reload and on every device, and goes by itself once the
	// environment is ready (the server sends it, tab open or not).
	const storedHeld = heldForSetupMessage(session.items);
	// The project whose setup the open chat shows in place (its banner steps aside).
	const storedHeldProjectId =
		storedHeld && selectedProject ? selectedProject.id : null;
	// A new project's empty chat is the person's: the setup runs in its own
	// chat in the background (one line beside the composer), never here.
	const heldProjects = useMemo(
		() =>
			storedHeldProjectId
				? new Set([...heldForSetup, storedHeldProjectId])
				: heldForSetup,
		[heldForSetup, storedHeldProjectId],
	);
	// The server sends a held message once the environment is ready, a few
	// seconds after this tab may see it ready: the open chat is read until the
	// message's turn shows (sessionRead polls while awaitingHeldDelivery).
	const storedHeldId = storedHeld?.id;
	useEffect(() => {
		if (
			!storedHeldId ||
			!activeSessionId ||
			!heldSendReleases(projectSetupStatus)
		)
			return;
		setAwaitedHeld((current) =>
			current?.messageId === storedHeldId && current.chatId === activeSessionId
				? current
				: {
						chatId: activeSessionId,
						messageId: storedHeldId,
						since: Date.now(),
					},
		);
	}, [activeSessionId, projectSetupStatus, storedHeldId]);
	// Its turn showed (the sidebar's clock goes too), the chat changed, or it
	// never came: the last read then shows the chat as the server has it.
	const heldArrived = awaitedHeld
		? messageDelivered(session.items, awaitedHeld.messageId)
		: false;
	useEffect(() => {
		if (!awaitedHeld) return;
		const finish = () => {
			setAwaitedHeld(null);
			void queryClient.invalidateQueries({ queryKey: ["agent-sessions"] });
		};
		if (heldArrived || awaitedHeld.chatId !== activeSessionId) {
			finish();
			return;
		}
		const timer = window.setTimeout(
			() => {
				finish();
				refetchOpenSession.current();
			},
			Math.max(0, awaitedHeld.since + HELD_DELIVERY_WATCH_MS - Date.now()),
		);
		return () => window.clearTimeout(timer);
	}, [activeSessionId, awaitedHeld, heldArrived, queryClient]);
	/** "Fix with the agent": the held message becomes a setup chat's request. */
	function setUpHeldWithAgent() {
		if (storedHeld) {
			const text = setupRequestKeeping(storedHeld.text);
			void editQueuedMessage(storedHeld.id, text, true).then(() =>
				heldSetup.mutate("plain"),
			);
			return;
		}
		const held = heldForSetupRef.current;
		if (!held?.startsNewChat) return;
		const text = setupRequestKeeping(held.text);
		heldForSetupRef.current = { ...held, text, environmentSetup: true };
		setHeldMessage((current) => (current ? { ...current, text } : current));
		heldSetup.mutate("plain");
	}
	const heldView =
		heldMessage && heldMessage.projectId === selectedProject?.id
			? { ...heldMessage, stored: false }
			: storedHeld && selectedProject
				? {
						projectId: selectedProject.id,
						messageId: storedHeld.id,
						text: storedHeld.text,
						// Its chat's first message: nothing but waiting messages in it.
						startsNewChat: session.items.every(
							(item) => item.kind === "userMessage" && item.queued,
						),
						stored: true,
					}
				: null;
	const heldFailed =
		projectSetupStatus === "failed" ||
		Boolean(
			projectSetup.data &&
				workspacePrepareStalled(projectSetup.data, Date.now()),
		);

	function openInspector(view: ToolsView) {
		// Opened for the chat's own pull request or issues: drop a clicked one.
		if (view === "pr")
			setClickedReferences((current) => ({
				...current,
				pullRequest: undefined,
			}));
		if (view === "issues")
			setClickedReferences((current) => ({ ...current, issue: undefined }));
		if (
			view === "files" ||
			view === "diff" ||
			view === "terminal" ||
			view === "desktop"
		)
			captureAnalytics("inspector_opened", { panel: view });
		// Timed only when the view actually opens (web-vitals.ts).
		if (inspectorView !== view || !inspectorOpen) {
			if (view === "files") startInteraction("files_open");
			if (view === "terminal") startInteraction("terminal_ready");
		}
		setInspectorView(view);
		setInspectorOpen(true);
	}

	/**
	 * The pointer or focus reached a workspace view: Files reads its tree and
	 * first file, Memory its files; Terminal and Desktop wake the
	 * chat's machine (if it has one; never creating one) so they connect
	 * without that wait.
	 */
	function intendView(view: ToolsView) {
		preloadInspectorPanels();
		if (view === "pr") {
			prefetchChatPullRequest();
			return;
		}
		const projectId = selectedProject?.id;
		const sessionId = activeSessionId;
		if (!projectId || !sessionId) return;
		if (view === "files") {
			void import("./files-inspector").then((module) =>
				module.prefetchWorkspaceFiles(queryClient, {
					projectId,
					sessionId,
					changes: fileChanges,
				}),
			);
			return;
		}
		if (view !== "terminal" && view !== "desktop") return;
		wakeChatMachine(projectId, sessionId);
	}

	/**
	 * Starts a chat's machine if it has one and it sleeps (a paused machine
	 * resumes in about 0.3 s, then answers its first command), at most once a
	 * minute per chat. Never creates one.
	 */
	function wakeChatMachine(projectId: string, sessionId: string) {
		const asked = resumedMachines.current.get(sessionId) ?? 0;
		if (Date.now() - asked < MACHINE_RESUME_INTERVAL_MS) return;
		resumedMachines.current.set(sessionId, Date.now());
		const readFiles = machineLongAsleep(
			sidebarChats.find((chat) => chat.id === sessionId)?.updatedAt,
			Date.now(),
		);
		void resumeMachine({ data: { projectId, sessionId, readFiles } }).catch(
			() => undefined,
		);
	}

	// Opening a chat left for long wakes its machine: a wake that slow is not
	// hidden by the time it takes to type (wake-on-open.ts).
	const openRow = sidebarChats.find((chat) => chat.id === activeSessionId);
	const wakeOnOpen =
		openRow !== undefined &&
		wakesOnOpen({
			updatedAt: openRow.updatedAt,
			now: Date.now(),
			running: openRow.turnStatus === "running",
			onComputer:
				isLocalProjectId(activeProjectId) ||
				chatIsOnComputer({
					held: localEntries?.find((entry) => entry.id === openRow.id),
					namedComputer: computerChatDeviceId(openRow.id),
					rowPlace: openRow.executionPlace,
				}),
			superAgent: openRow.role === "y2",
		});
	const wakeChatMachineRef = useRef(wakeChatMachine);
	wakeChatMachineRef.current = wakeChatMachine;
	useEffect(() => {
		if (!wakeOnOpen || !activeProjectId || !activeSessionId) return;
		const timer = window.setTimeout(() => {
			if (document.visibilityState === "visible")
				wakeChatMachineRef.current(activeProjectId, activeSessionId);
		}, WAKE_ON_OPEN_AFTER_MS);
		return () => window.clearTimeout(timer);
	}, [wakeOnOpen, activeProjectId, activeSessionId]);

	const intendViewRef = useRef(intendView);
	intendViewRef.current = intendView;
	// An open inspector is a click from Files: read its tree ahead.
	useEffect(() => {
		if (!inspectorOpen || !activeProjectId || !activeSessionId) return;
		const timer = window.setTimeout(
			() => intendViewRef.current("files"),
			FILES_READ_AHEAD_MS,
		);
		return () => window.clearTimeout(timer);
	}, [inspectorOpen, activeProjectId, activeSessionId]);

	/**
	 * A file named in the chat. An edit tool call's file opens its diff in
	 * Changes while the chat's changes list it; anything else opens in Files.
	 */
	function openMentionedFile(path: string, from?: FileClickOrigin) {
		const panel = panelForFileClick(path, from, fileChanges);
		editFocus.current = panel.view === "diff" ? panel.path : undefined;
		setSelectedFilePath(panel.path);
		openInspector(panel.view);
	}
	// An edit opened in Changes from the chat's own list (the panel was
	// closed, the workspace's diff unread): once the workspace's diff is read,
	// a file it no longer lists (reverted, deleted) opens in Files instead.
	const editFocus = useRef<string>(undefined);
	useEffect(() => {
		const path = editFocus.current;
		if (!path) return;
		if (!inspectorOpen || inspectorView !== "diff") {
			editFocus.current = undefined;
			return;
		}
		if (chatOnComputer || localFiles) {
			if (localFiles && worktreeChanges.isFetching) return;
		} else if (gitChanges.isFetching || !gitChanges.isFetched) return;
		editFocus.current = undefined;
		const panel = panelForFileClick(path, "edit", fileChanges);
		if (panel.view === "files") {
			setSelectedFilePath(panel.path);
			setInspectorView("files");
		}
	}, [
		inspectorOpen,
		inspectorView,
		chatOnComputer,
		localFiles,
		worktreeChanges.isFetching,
		gitChanges.isFetching,
		gitChanges.isFetched,
		fileChanges,
	]);

	/** Opening another project leaves nothing of the previous project's chat on screen. */
	function selectProject(projectId: string) {
		closeFullPages();
		if (projectId === selectedProject?.id) return;
		setSelectedProjectId(projectId);
		// The project change below is this one: it keeps the chat opened here.
		chatsProjectId.current = projectId;
		bumpSessionEpoch();
		pendingNewChatRef.current = false;
		setInspectorView("overview");
		setSelectedFilePath(undefined);
		setDesktop({ status: "stopped" });
		// The project's latest chat opens now, from the view the page holds or
		// the browser's copy, like a clicked chat; not after its list re-reads.
		const listed =
			queryClient.getQueryData<readonly SidebarChat[]>([
				"agent-sessions",
				projectId,
			]) ?? [];
		const latest = chatOpenedWithProject({
			chats: listed,
			composerDraft: composerDraftRef.current,
		})?.id;
		selectedSessionIdRef.current = latest;
		setSelectedSessionId(latest);
		setSession((current) => sessionWithoutOpenChat(current));
		if (latest) showChatView(latest, listed);
	}

	function openAddProject() {
		setSettingsOpen(false);
		// Leave the Memory, Pull requests or Issues page: it would stay on screen
		// behind the project picker (startNewChat closes it the same way).
		closeFullPages();
		bumpSessionEpoch();
		selectedSessionIdRef.current = undefined;
		setSelectedSessionId(undefined);
		// Only the open chat is cleared: sign-in, models and canSend belong to
		// the account, and nothing reads them back while the draft has no chat,
		// so clearing them left Send disabled after a project was added.
		setSession((current) => ({
			...current,
			workspaceId: null,
			agentSessionId: null,
			selectedBranch: undefined,
			items: [],
			turnStatus: "idle",
		}));
		setComposerDraft(true);
		setProjectPickerOpen(true);
		setProjectPickerAdding(true);
		if (compact) setProjectsOpen(false);
	}

	/**
	 * Rerun setup (the person asked for it): a new chat in that project that
	 * sends the setup request by itself and opens, so they watch it. A new
	 * project's first setup never comes here: it starts in the background
	 * (startsBackgroundProjectSetup).
	 */
	function startProjectSetup(projectId: string) {
		setSettingsOpen(false);
		startNewChat(projectId);
		environmentSetupEpochRef.current = sessionEpoch.current;
		autoSendEpochRef.current = sessionEpoch.current;
		setComposerPrefill({
			text: ENVIRONMENT_SETUP_PROMPT,
			at: Date.now(),
			send: true,
		});
	}

	const projectForFolder = useProjectForFolder(projects.data ?? [], {
		superAgent: false,
	});
	const listedProjects = useRef(projects.data);
	listedProjects.current = projects.data;
	/** The folder's project, once the page lists it: a send before that has no project to go to. */
	async function listedProjectForFolder(folder: string) {
		const project = await projectForFolder(folder);
		if (!project) return null;
		const listed = () =>
			listedProjects.current?.some((entry) => entry.id === project.id);
		if (!listed())
			void queryClient.invalidateQueries({ queryKey: ["projects"] });
		for (let waited = 0; waited < 5000 && !listed(); waited += 100)
			await new Promise((done) => setTimeout(done, 100));
		return project;
	}
	/** Without the project the chat still opens; sending in it asks for one. */
	async function selectProjectOfFolder(folder: string) {
		const project = await listedProjectForFolder(folder).catch(() => null);
		if (project) setSelectedProjectId(project.id);
	}
	// The desktop's mods service, only with the customization flag (customization-flag.tsx).
	const customizationBridge = useCustomizationBridge();
	/**
	 * A new local chat in the app's mods folder (worked in place, so every
	 * save shows live). Sent requests open so the person watches them. A
	 * chat's Open Customize leaves the request in the composer.
	 */
	async function startCustomizeChat(
		text: string,
		options: { readonly send?: boolean } = {},
	) {
		const mods = customizationBridge;
		if (!mods) return;
		const { folder } = await mods.prepareCustomize();
		const project = await listedProjectForFolder(folder);
		if (!project) throw new Error("The app could not open the mods folder.");
		setSettingsOpen(false);
		startNewChat(project.id);
		if (options.send === false) {
			// A chat's Open Customize: the request waits in the composer.
			setComposerPrefill({ text, at: Date.now() });
			return;
		}
		autoSendEpochRef.current = sessionEpoch.current;
		setComposerPrefill({ text, at: Date.now(), send: true });
	}
	const startCustomizeChatRef = useRef(startCustomizeChat);
	startCustomizeChatRef.current = startCustomizeChat;
	const startedCustomize = useRef<number | null>(null);
	// A deep link (?settings=mods&customize=…) used to fill a box on this page.
	// It opens the Customize chat instead, with the request waiting to send.
	useEffect(() => {
		if (!customizePrefill || startedCustomize.current === customizePrefill.at)
			return;
		if (!desktopBridge()?.mods) return;
		startedCustomize.current = customizePrefill.at;
		startCustomizeChatRef
			.current(customizePrefill.text, { send: false })
			.catch((error: unknown) =>
				toast.error(
					error instanceof Error ? error.message : "Could not open Customize.",
				),
			);
	}, [customizePrefill]);
	// A chat's Open Customize card (open-customize-card.tsx): in the desktop
	// app it starts the Customize chat here. The request waits in the composer
	// unless the event says to send it.
	useEffect(() => {
		const listener = (event: Event) => {
			const detail = (event as CustomEvent<OpenCustomizeDetail>).detail;
			if (!desktopBridge()?.mods) return;
			detail.handled = true;
			startCustomizeChatRef
				.current(detail.request, { send: detail.send === true })
				.catch((error: unknown) =>
					toast.error(
						error instanceof Error
							? error.message
							: "Could not open Customize.",
					),
				);
		};
		window.addEventListener(OPEN_CUSTOMIZE_EVENT, listener);
		return () => window.removeEventListener(OPEN_CUSTOMIZE_EVENT, listener);
	}, []);

	const leftUsedChats = useRef(new Set<string>());
	/**
	 * Chats this computer holds. Their server rows stay empty (the content never
	 * reaches the server), so the server must not reopen one as a new chat.
	 */
	async function heldLocalChatIds(): Promise<string[]> {
		// Chats the page left with a message in them count too: the computer's list
		// may not hold a chat sent a moment ago yet.
		const ids = new Set(leftUsedChats.current);
		try {
			const list = await desktopBridge()?.chats?.list();
			if (list?.available) for (const chat of list.chats) ids.add(chat.id);
		} catch {
			// the page's own record still applies
		}
		return [...ids];
	}

	function startNewChat(projectId?: string) {
		noteUiAction("new-chat");
		// A new chat wins over the address's chat still waiting to open (openChat).
		linkedChat.current = null;
		if (session.agentSessionId && session.items.length > 0)
			leftUsedChats.current.add(session.agentSessionId);
		closeFullPages();
		const targetProjectId = projectId ?? selectedProject?.id;
		if (!targetProjectId) {
			openAddProject();
			return;
		}
		// On a phone the sidebar covers the chat it opens.
		if (compact) setProjectsOpen(false);
		if (projectId) setSelectedProjectId(projectId);
		const newChatHarnessId = harnessId;
		setComposerDraft(false);
		setProjectPickerOpen(false);
		const epoch = bumpSessionEpoch();
		// Until the new chat exists, polls and sends must not reach the old one.
		creatingChatEpoch.current = epoch;
		chatCreation.current?.settle(false);
		let settleCreation: (made: boolean) => void = () => undefined;
		chatCreation.current = {
			promise: new Promise<boolean>((done) => {
				settleCreation = done;
			}),
			settle: (made) => settleCreation(made),
		};
		selectedSessionIdRef.current = undefined;
		setSelectedSessionId(undefined);
		setSession((current) => ({
			...current,
			agentSessionId: null,
			selectedBranch: undefined,
			listedModelId: "",
			models: [],
			items: [],
			turnStatus: "idle",
			connection: { status: "disconnected" },
			canSend: false,
		}));
		// A project of this computer has no server: its new chat is made here, and the app's own
		// store holds it from the first message (local-only mode).
		(isLocalProjectId(targetProjectId)
			? Promise.resolve({ id: crypto.randomUUID(), listedModelId: "" })
			: heldLocalChatIds().then((avoidSessionIds) =>
					startSession({
						data: {
							projectId: targetProjectId,
							harnessId: newChatHarnessId,
							avoidSessionIds,
						},
					}),
				)
		)
			.then((created) => {
				if (epoch !== sessionEpoch.current) {
					settleCreation(false);
					return;
				}
				creatingChatEpoch.current = null;
				// The first message already went to a chat of its own meanwhile (a
				// folder on this computer): that chat stays open. The late answer
				// took the screen with this empty chat, showing the message there
				// as "Sending…" while it ran in the folder's chat (seen on CI).
				if (pendingNewChatRef.current || selectedSessionIdRef.current) {
					settleCreation(false);
					return;
				}
				createdChatId.current = created.id;
				selectedSessionIdRef.current = created.id;
				setSelectedSessionId(created.id);
				setInspectorView("overview");
				setSelectedFilePath(undefined);
				setDesktop({ status: "stopped" });
				setSession((current) => ({
					...current,
					agentSessionId: created.id,
					selectedBranch: undefined,
					listedModelId: created.listedModelId || current.listedModelId,
					items: [],
					turnStatus: "idle",
					connection: { status: "disconnected" },
					canSend: false,
				}));
				void refetchChats();
				settleCreation(true);
			})
			.catch((cause) => {
				if (epoch !== sessionEpoch.current) {
					settleCreation(false);
					return;
				}
				creatingChatEpoch.current = null;
				// Still the person's new chat: a draft, whose first message makes it.
				// With nothing marking it, the project's latest chat opened over the
				// box at the next read of the list, and took what was typed.
				composerDraftRef.current = true;
				setComposerDraft(true);
				setSession((current) => ({
					...current,
					connection: {
						status: "failed",
						provider: newChatHarnessId,
						message: publicFailureMessage(cause),
					},
					canSend: false,
				}));
				settleCreation(true);
			});
	}

	/**
	 * Typing in an empty new chat copies its machine while the message is
	 * written; typing a follow-up in a chat whose machine sleeps wakes it, so
	 * the turn finds it running. Typing, not opening: a chat opened only to
	 * read must not start its machine (vCPU is billed while it runs).
	 */
	function prewarmOpenChat() {
		const chatId = session.agentSessionId;
		const projectId = selectedProject?.id;
		if (!chatId || !projectId || session.turnStatus === "running") return;
		// Y² has no machine to copy or wake.
		if (sidebarChats.find((chat) => chat.id === chatId)?.role === "y2") return;
		if (session.items.length) {
			wakeChatMachine(projectId, chatId);
			return;
		}
		if (prewarmedChats.current.has(chatId)) return;
		prewarmedChats.current.add(chatId);
		void prewarmSession({ data: { projectId, sessionId: chatId } }).catch(
			() => undefined,
		);
	}

	function deleteChat(chatId: string) {
		endReadyOnComputer(chatId);
		// A chat of a project of this computer has no server record to archive:
		// this computer's store archives it (it was a silent no-op).
		const owner =
			projectChats.find((group) =>
				group.chats.some((chat) => chat.id === chatId),
			)?.project.id ?? selectedProject?.id;
		if (owner && isLocalProjectId(owner) && desktopBridge()?.local) {
			archiveLocal(chatId);
			return;
		}
		if (!selectedProject) {
			return;
		}
		removeChat.mutate({ projectId: selectedProject.id, sessionId: chatId });
		leaveChat(chatId);
	}

	/** A chat that just left the lists: its cached view goes, and the open chat moves to a neighbour. */
	function leaveChat(chatId: string) {
		sessionViews.current.delete(chatId);
		void chatCache?.forget([chatId]);
		const nextId = selectedChatIdAfterDelete({
			chats: sidebarChats,
			selectedChatId: activeSessionId,
			deletedChatId: chatId,
		});
		if (activeSessionId === chatId) {
			bumpSessionEpoch();
			setSelectedSessionId(nextId);
			setInspectorView("overview");
			setSelectedFilePath(undefined);
			setDesktop({ status: "stopped" });
			// The neighbour opens like a clicked chat, on its own model.
			if (nextId) {
				selectedSessionIdRef.current = nextId;
				showChatView(nextId, sidebarChats);
				return;
			}
			setSession((current) => ({
				...current,
				agentSessionId: null,
				selectedBranch: undefined,
				items: [],
				turnStatus: "idle",
				connection: { status: "disconnected" },
				canSend: false,
			}));
		}
	}

	/**
	 * Archives a Super agent: its row leaves the sidebar, its chat is kept
	 * (Settings > Archived, or Undo here), and nothing makes a new one.
	 */
	function archiveSuperAgent(input: {
		id: string;
		projectId: string;
		label: string;
	}) {
		const refresh = () =>
			Promise.all(
				[
					["projects"],
					LOCAL_PROJECTS_KEY,
					["agent-sessions"],
					["archived"],
				].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
			);
		void applySuperAgentChange(input.projectId, {
			action: "archive",
			id: input.id,
		})
			.then(async (answer) => {
				if (!answer.ok) {
					toast.error(answer.message);
					return;
				}
				leaveChat(input.id);
				void refresh();
				toast(`Archived ${input.label}.`, {
					action: {
						label: "Undo",
						onClick: () =>
							void applySuperAgentChange(input.projectId, {
								action: "restore",
								id: input.id,
							}).then((back) => {
								if (!back.ok) toast.error(back.message);
								return refresh();
							}),
					},
				});
			})
			.catch(() => toast.error("Could not archive the Super agent."));
	}

	function removeProject(projectId: string) {
		const listed = projects.data ?? [];
		const nextId = selectedProjectIdAfterDelete({
			projects: listed,
			selectedProjectId: selectedProject?.id,
			deletedProjectId: projectId,
		});
		removeOwnedProject.mutate(projectId);
		queryClient.removeQueries({ queryKey: ["agent-sessions", projectId] });
		void chatCache?.keepOnly(projectId, []);
		setSelectedProjectId(nextId);
		if (selectedProject?.id === projectId) {
			bumpSessionEpoch();
			selectedSessionIdRef.current = undefined;
			setSelectedSessionId(undefined);
			setInspectorView("overview");
			setSelectedFilePath(undefined);
			setDesktop({ status: "stopped" });
			setComposerDraft(!nextId);
			setProjectPickerOpen(false);
			setSession((current) => ({
				...current,
				workspaceId: null,
				agentSessionId: null,
				selectedBranch: undefined,
				items: [],
				turnStatus: "idle",
				connection: { status: "disconnected" },
				canSend: false,
			}));
		}
	}

	async function signOut() {
		await clearChatCache();
		await authClient.signOut();
		window.location.assign("/");
	}

	/** Archives a chat only this computer holds (kept here, never listed again) with a way back. */
	function archiveLocal(id: string) {
		const changed = () =>
			window.dispatchEvent(new Event(LOCAL_ENTRIES_CHANGED));
		void archiveLocalChat(id, true).then((done) => {
			changed();
			// Never silent: a chat the cloud holds is archived from the cloud's list.
			if (!done) {
				toast("This chat can't be archived here.");
				return;
			}
			toast("Archived.", {
				action: {
					label: "Undo",
					onClick: () => void archiveLocalChat(id, false).then(changed),
				},
			});
		});
	}

	/** Saves the person's own title for a chat on this computer; the lists read again. */
	function renameLocal(id: string, title: string) {
		void renameLocalChat(id, title).then((saved) => {
			window.dispatchEvent(new Event(LOCAL_ENTRIES_CHANGED));
			if (!saved) toast("Could not rename.");
		});
	}

	function openImportedChat(id: string) {
		void refetchChats();
		openChat(id);
	}

	/** A session just brought in opens in its folder's project: a new account has none yet. */
	async function openSessionChat(opened: OpenedSessionView) {
		await selectProjectOfFolder(opened.folder);
		openImportedChat(opened.chatId);
	}

	/** The first hello's Carry on: the session's chat opens and its work goes on. */
	async function carryOnImported(opened: OpenedSessionView) {
		await openSessionChat(opened);
		autoSendEpochRef.current = sessionEpoch.current;
		setComposerPrefill({ text: CARRY_ON_TEXT, at: Date.now(), send: true });
	}
	const openRepositoryPicker = useCallback(
		() => setProjectPickerOpen(true),
		[],
	);

	function openChat(id: string) {
		noteUiAction("open-chat");
		noteChatOpened();
		// Another chat opened: the address's chat, if still waiting to open, no
		// longer does (it opened over the person's click once its computer's list
		// came in, and the address bar stayed on it until then).
		linkedChat.current = null;
		startInteraction("chat_switch");
		closeFullPages();
		// On a phone the sidebar covers the chat it opens.
		if (compact) setProjectsOpen(false);
		setComposerDraft(false);
		setProjectPickerOpen(false);
		selectedSessionIdRef.current = id;
		bumpSessionEpoch();
		setSelectedSessionId(id);
		setInspectorView("overview");
		setSelectedFilePath(undefined);
		setDesktop({ status: "stopped" });
		showChatView(id, rowsBeside(id));
		// Chats brought in before there is any project: this one's folder becomes the first.
		const folder = selectedProject
			? undefined
			: localEntries?.find((entry) => entry.id === id)?.folder;
		if (folder) void selectProjectOfFolder(folder);
	}

	/** The status of a chat in this computer's store (the desktop app); absent for a chat it does not hold. */
	function storeChatTurnStatus(id: string): SessionTurnStatus | undefined {
		const entry = localEntries?.find(
			(item) => item.id === id && item.complete && !item.movedToCloud,
		);
		const listed = entry ? localTurnStatus(entry.state) : undefined;
		// The list the page holds is some seconds old; the store's last word is newer.
		const turn = computerTurn(id);
		if (turn === "running") return "running";
		return turn === "ended" && listed === "running" ? "completed" : listed;
	}

	/** What the page knows of a chat's harness now: its row, its place, the view held (use-chat-harness.ts decides). */
	function harnessFacts(
		id: string,
		view?: PublicCodexSession,
		listed: readonly SidebarChat[] = rowsBeside(id),
	) {
		const row = listed.find((chat) => chat.id === id);
		const held = localEntries?.find((entry) => entry.id === id);
		return {
			listedHarnessId: row?.harnessId,
			connectionProvider: view ? connectedProviderId(view.connection) : null,
			// A chat that moved to the cloud: a view held from before names the computer's model.
			listedModelId:
				row?.listedModelId ||
				(row?.executionPlace === "cloud" || held?.movedToCloud
					? null
					: view?.listedModelId),
			onComputer: chatIsOnComputer({
				held,
				namedComputer: computerChatDeviceId(id),
				rowPlace: row?.executionPlace,
			}),
		};
	}
	useLayoutEffect(() => chatHarnessRef.current.settle(session));

	/** The list a chat's row is in: its project's, else the open project's. */
	function rowsBeside(id: string): readonly SidebarChat[] {
		return (
			projectChats.find((group) => group.chats.some((chat) => chat.id === id))
				?.chats ?? sidebarChats
		);
	}

	/**
	 * Puts an opened chat on screen at once: the view the page holds, else
	 * an empty view the browser's cached copy fills; the open chat's server
	 * read (sessionRead) then replaces either. The epoch was bumped already.
	 */
	function showChatView(id: string, listed: readonly SidebarChat[]) {
		const cached = sessionViews.current.get(id);
		chatHarness.opened(id, cached, listed);
		if (cached) {
			// A held view with nothing in it yet (its items still being read) is not a new chat.
			if (cached.items.length === 0) setLoadingChatId(id);
			// The held transcript may be minutes old; whether the chat is running
			// comes from what the page knows now (the hub, then the sidebar).
			const openedStatus = openedTurnStatus(
				{
					hub: userHubStore.turnStatus(id),
					listed: listedChatTurnStatus(listed, id),
					store: storeChatTurnStatus(id),
					heldFresh:
						Date.now() - (viewHeldAt.current.get(id) ?? 0) <=
						HELD_VIEW_FRESH_MS,
				},
				cached,
			);
			setSession(
				openedStatus === cached.turnStatus
					? cached
					: { ...cached, turnStatus: openedStatus },
			);
			return;
		}
		const listedTurn = openedTurnStatus({
			hub: userHubStore.turnStatus(id),
			listed: listedChatTurnStatus(listed, id),
			store: storeChatTurnStatus(id),
		});
		const listedModelId = listedChatModelId(listed, id);
		setLoadingChatId(id);
		setSession((current) => ({
			...current,
			agentSessionId: id,
			selectedBranch: undefined,
			// Never the chat open before: its model is not this chat's.
			listedModelId,
			items: [],
			turnStatus: listedTurn,
			connection: { status: "disconnected" },
			canSend: false,
		}));
		showCachedChat(id);
	}

	/**
	 * Shows the browser's copy of a chat opened without a held view, until
	 * the server's read (already under way) replaces it. A copy that lands
	 * after the server's view, or after another open, is dropped.
	 */
	function showCachedChat(id: string) {
		const epoch = sessionEpoch.current;
		void chatCache?.read(id).then((view) => {
			if (
				!view ||
				epoch !== sessionEpoch.current ||
				serverViewEpoch.current === epoch ||
				selectedSessionIdRef.current !== id ||
				composerDraftRef.current
			)
				return;
			setSession((current) =>
				current.agentSessionId === id && current.items.length === 0
					? // The copy's transcript, never its word on a turn known to run now.
						isTurnRunning(current.turnStatus)
						? { ...view, turnStatus: current.turnStatus }
						: view
					: current,
			);
		});
	}

	/** A hovered chat's cached copy, held so opening it shows at once. */
	function holdCachedChat(chatId: string) {
		void chatCache?.read(chatId).then((view) => {
			if (!view || sessionViews.current.has(chatId)) return;
			sessionViews.current.set(chatId, view);
			restoredChats.current.add(chatId);
		});
	}

	/** The open chat's older turns being read, by the oldest item shown then. */
	const olderRead = useRef<string | null>(null);
	/** When reading older turns last failed: the next try waits a little. */
	const olderFailedAt = useRef(0);
	/** The helper whose older items are being read (a helper is read as its last page). */
	const [olderHelperLoading, setOlderHelperLoading] = useState<string | null>(
		null,
	);
	const olderHelperRead = useRef<string | null>(null);
	const olderHelperFailedAt = useRef(0);
	/** Reads the helper's items before the oldest its view holds and puts them above. */
	function loadOlderHelperItems(helperId: string) {
		const projectId = activeProjectId;
		const chatId = activeSessionId;
		if (!projectId || !chatId || olderHelperRead.current) return;
		if (Date.now() - olderHelperFailedAt.current < OLDER_RETRY_MS) return;
		const key = chatSideKeys.tasks(projectId, chatId);
		const before = queryClient
			.getQueryData<readonly AgentTaskActivity[]>(key)
			?.find((task) => task.id === helperId)?.itemsFrom;
		if (!before) return;
		olderHelperRead.current = helperId;
		setOlderHelperLoading(helperId);
		void getOlderHelperItems({ data: { projectId, helperId, before } })
			.then((page) =>
				queryClient.setQueryData<readonly AgentTaskActivity[]>(key, (tasks) =>
					tasks?.map((task) =>
						task.id === helperId
							? withOlderHelperPage(task, { ...page, before })
							: task,
					),
				),
			)
			// A failed read is tried again once the reader scrolls after a pause.
			.catch(() => {
				olderHelperFailedAt.current = Date.now();
			})
			.finally(() => {
				olderHelperRead.current = null;
				setOlderHelperLoading(null);
			});
	}
	const [olderLoading, setOlderLoading] = useState(false);
	/**
	 * Reads the turns before the oldest one shown and puts them above it. A
	 * chat whose transcript no longer holds that item (a restore rewrote it)
	 * is read again instead.
	 */
	function loadOlderItems() {
		const view = currentSessionRef.current;
		const chatId = view.agentSessionId;
		const before = view.items[0]?.id;
		const projectId = activeProjectId;
		if (!view.hasOlderItems || !chatId || !before || !projectId) return;
		if (olderRead.current) return;
		if (Date.now() - olderFailedAt.current < OLDER_RETRY_MS) return;
		olderRead.current = before;
		setOlderLoading(true);
		const epoch = sessionEpoch.current;
		const settle = () => {
			olderRead.current = null;
			setOlderLoading(false);
		};
		void readOlderSessionItems({
			data: { projectId, sessionId: chatId, before },
		})
			.then(async (page) => {
				if (epoch !== sessionEpoch.current) return;
				if (!page.found) {
					const fresh = await readSession({
						data: { projectId, sessionId: chatId, harnessId },
					});
					if (epoch !== sessionEpoch.current) return;
					sessionViews.current.set(chatId, fresh);
					chatCache?.write(projectId, fresh);
					setSession((current) =>
						current.agentSessionId === chatId ? fresh : current,
					);
					return;
				}
				const older = { ...page, chatId, beforeId: before };
				const cached = sessionViews.current.get(chatId);
				if (cached)
					sessionViews.current.set(chatId, withOlderPage(cached, older));
				setSession((current) => withOlderPage(current, older));
			})
			// A failed read is tried again once the reader scrolls after a pause.
			.catch(() => {
				olderFailedAt.current = Date.now();
			})
			.finally(settle);
	}

	/**
	 * Reads a chat's view before it is opened (on hover, or the open project's
	 * latest chats once the page is idle), so opening it shows the transcript
	 * at once; the open reads it again. Never replaces a view the page holds.
	 */
	function readAheadChat(chatId: string, replaceStale = false) {
		const held = sessionViews.current.get(chatId);
		const heldIsStale =
			replaceStale &&
			held !== undefined &&
			heldViewConfirmation({
				heldAt: viewHeldAt.current.get(chatId) ?? 0,
				now: Date.now(),
				viewStatus: held.turnStatus,
				live: liveChatTurnStatus({
					hub: userHubStore.turnStatus(chatId),
				}),
			}) === "unconfirmed";
		if (
			(held !== undefined &&
				!restoredChats.current.has(chatId) &&
				!heldIsStale) ||
			viewReads.current.has(chatId)
		)
			return;
		const listed = projectChats.find((group) =>
			group.chats.some((chat) => chat.id === chatId),
		);
		if (!listed) return;
		holdCachedChat(chatId);
		const read = readSession({
			data: {
				projectId: listed.project.id,
				sessionId: chatId,
				harnessId: listedChatHarnessId(listed.chats, chatId, harnessId),
			},
		})
			.then((view) => {
				if (view.agentSessionId !== chatId) {
					void chatCache?.forget([chatId]);
					return null;
				}
				if (
					!sessionViews.current.has(chatId) ||
					restoredChats.current.has(chatId) ||
					heldIsStale
				) {
					// Never over a chat that is open now: its own read is the truth.
					if (selectedSessionIdRef.current !== chatId) {
						sessionViews.current.set(chatId, view);
						restoredChats.current.delete(chatId);
						viewHeldAt.current.set(chatId, Date.now());
					}
				}
				chatCache?.write(listed.project.id, view);
				return view;
			})
			.catch(() => null)
			.finally(() => viewReads.current.delete(chatId));
		viewReads.current.set(chatId, read);
	}
	const readAheadRef = useRef(readAheadChat);
	readAheadRef.current = readAheadChat;

	/** The send did not go out: take its message back, unlock the turn, say why. */
	function abandonSend(pending: PendingSend, message: string | null) {
		if (pendingSendRef.current === pending) pendingSendRef.current = null;
		if (message) toast.error(message);
		sendsRef.current = sendsRef.current.filter(
			(send) => send.id !== pending.messageId,
		);
		// Keyed by the message id, so it only touches a view that still shows
		// this send: its "Thinking" never outlives the send, even if the chat
		// was reselected meanwhile.
		setSession((current) =>
			sessionWithoutFailedSend(
				current,
				pending.messageId,
				pending.previousTurnStatus,
			),
		);
		if (pending.epoch === sessionEpoch.current) {
			// A first message that made no chat returns to the new-chat draft.
			if (pending.startsNewChat && !selectedSessionIdRef.current) {
				pendingNewChatRef.current = false;
				composerDraftRef.current = true;
				setComposerDraft(true);
			}
		}
		pending.settle(unsentResult(pending.epoch, pending.chatId));
	}
	abandonSendRef.current = abandonSend;

	function unsentResult(
		sentEpoch: number,
		sentChatId: string | undefined,
	): ComposerSendResult {
		return unsentSendReturnsHere({
			sentEpoch,
			currentEpoch: sessionEpoch.current,
			sentChatId,
			openChatId: selectedSessionIdRef.current,
		})
			? "unsent"
			: "unsentElsewhere";
	}

	/** The chat as the server holds it once it has this message, else null. */
	async function viewHoldingSend(
		pending: PendingSend,
		sessionId: string | null | undefined,
	) {
		if (!pending.scope.projectId) return null;
		// A new chat's first send has no chat id yet: the server finds the
		// chat that queued this message id, if any.
		const view = await getCodexSession({
			data: {
				projectId: pending.scope.projectId,
				harnessId: pending.scope.harnessId,
				...(sessionId ? { sessionId } : { userMessageId: pending.messageId }),
			},
		});
		return view?.connection && sendWasQueued(view.items, pending.messageId)
			? view
			: null;
	}

	/**
	 * A send that errored may still have landed (the reply was lost, or reading
	 * the chat back failed after the message was stored). Ask the server before
	 * taking the message back; if it holds the message, keep following the turn.
	 */
	async function sendLanded(pending: PendingSend, view: PublicCodexSession) {
		try {
			const landed = await withinTimeout(
				viewHoldingSend(
					pending,
					pending.scope.sessionId ?? view.agentSessionId,
				),
				SEND_TIMEOUT_MS,
				SEND_TIMEOUT_MESSAGE,
			);
			if (!landed) return false;
			applySessionView(pending.epoch, landed);
			return true;
		} catch {
			return false;
		}
	}

	/** The message waits for the connection (shown as "Sending…"), or no longer does. */
	function markSendWaiting(pending: PendingSend, waiting: boolean) {
		sendsRef.current = sendsWaiting(
			sendsRef.current,
			pending.messageId,
			waiting,
			Date.now(),
		);
	}

	/** The transcript with the sent message at its end (once, by message id). */
	function itemsWithSentMessage(
		items: PublicCodexSession["items"],
		pending: PendingSend,
	) {
		return sessionItemsQueuedWithUser(
			items,
			pending.text,
			pending.messageId,
			pending.approvesPlan,
			pending.attachments?.map((file) => {
				const id = crypto.randomUUID();
				return {
					id,
					name: safeAttachmentName(file.name),
					mediaType: file.mediaType,
					size: base64ByteLength(file.base64),
					...sentPasteFields(id, file),
				};
			}),
		);
	}

	/**
	 * Remembers a message just shown as sent, so no server view takes it off
	 * the screen before one holds it. Unconfirmed after a few seconds it shows
	 * a subtle "Sending…" and the chat is read over HTTP (2 s, then 1, 2, 4, 8,
	 * at most 15 s apart) until a view holds it: no socket is involved.
	 */
	function registerSend(pending: PendingSend) {
		sendsRef.current = [
			...sendsRef.current.filter((send) => send.id !== pending.messageId),
			{ id: pending.messageId, text: pending.text, sentAt: Date.now() },
		];
		sendConfirmer.current.watch(pending.messageId);
	}

	/** A chat's sends go out one at a time, in order. */
	const sendsInOrder = useRef(
		createSendsInOrder({ maxWaitMs: SEND_TIMEOUT_MS }),
	);
	/** The line a chat's sends wait in: a chat started on a computer keeps the one it was drawn under. */
	const sendLine = (chatId: string | undefined) =>
		chatId && (drawnAs.current.get(chatId) ?? chatId);
	/** A new chat's first message, until the chat has its id: Stop finds it here. */
	const newChatLine = (epoch: number) => `new:${epoch}`;
	async function deliverSend(pending: PendingSend, view: PublicCodexSession) {
		noteUiAction("send");
		if (pendingSendRef.current === pending) pendingSendRef.current = null;
		const { epoch, scope, chatId } = pending;
		setBusyChatIds((ids) => withBusyChat(ids, chatId));
		if (chatId)
			sendsByChat.current.set(
				chatId,
				(sendsByChat.current.get(chatId) ?? 0) + 1,
			);
		let requested = false;
		try {
			const resolvedModel =
				pending.modelId ||
				preferredSessionModelId(sessionModelsFromListed(view.models), {
					lastUsedId: view.listedModelId,
					excludedIds: view.blockedListedModelIds,
				});
			if (!resolvedModel) throw new Error("Select a model before sending.");
			if (
				placeLacksItsModel({
					namesPlace: Boolean(pending.localPlace),
					modelId: resolvedModel,
				})
			)
				throw new Error(PLACE_WITHOUT_ITS_MODEL);
			if (epoch === sessionEpoch.current) registerSend(pending);
			if (epoch === sessionEpoch.current && pending.heldForSetup) {
				// Shown held at once; no turn starts until the environment is ready.
				setSession((current) => ({
					...current,
					items: itemsWithSentMessage(current.items, pending).map((item) =>
						item.kind === "userMessage" && item.id === pending.messageId
							? { ...item, queued: true as const, heldForSetup: true as const }
							: item,
					),
				}));
			} else if (epoch === sessionEpoch.current) {
				stopRequestedFor.current = null;
				setStoppingChatId(null);
				setSession((current) => {
					const items = itemsWithSentMessage(current.items, pending);
					return {
						...current,
						turnStatus: "running",
						// Sent during a run, it waits for the run's next step.
						items:
							current.turnStatus === "running"
								? markedQueuedSend(
										items,
										pending.messageId,
										parseLocalRouteId(resolvedModel) !== null,
									)
								: items,
					};
				});
			}
			// A local-only chat's first message joins its folder's project.
			const sendProjectId = pending.localPlace?.projectId ?? scope.projectId;
			if (sendProjectId && chatId) {
				queryClient.setQueryData(
					["agent-sessions", sendProjectId],
					(current: readonly SidebarChat[] | undefined) =>
						pending.heldForSetup
							? withChatHeldForSetup(current ?? [], chatId, pending.text)
							: withChatSent(current ?? [], chatId, pending.text),
				);
			}
			requested = true;
			// A chat that runs on this computer starts the turn here at once while
			// the app registers the send with the server (chats.send); a "no" is the
			// server send, with the same message id (session-source.ts owns the order
			// and logs why).
			// A new chat on a computer this browser lists live (a local-only user's):
			// the computer reserves the chat's id in the folder it named, and the first
			// message goes to it sealed through the relay. The server records nothing
			// (the empty draft row this page made for the composer is removed below).
			let sendChatId = scope.sessionId ?? view.agentSessionId;
			const livePlace =
				pending.localPlace && isLiveComputer(pending.localPlace.deviceId)
					? pending.localPlace
					: null;
			const liveStart = livePlace !== null;
			const startOnComputer = async () => {
				// A message sent while the computer was still making the chat goes to that chat.
				const started = chatId && startedAs.current.get(chatId);
				if (started) sendChatId = started;
				if (!livePlace) return;
				if (!started) {
					const made = await startChatOnLiveComputer({
						deviceId: livePlace.deviceId,
						projectId: sendProjectId ?? livePlace.folder,
						folderId: livePlace.folder,
					});
					sendChatId = made;
					if (chatId) {
						startedAs.current.set(chatId, made);
						drawnAs.current.set(made, chatId);
					} else if (epoch === sessionEpoch.current)
						createdChatId.current = made;
				}
				// The person may have opened another chat meanwhile: it stays.
				if (epoch !== sessionEpoch.current || !sendChatId) return;
				selectedSessionIdRef.current = sendChatId;
				setSelectedSessionId(sendChatId);
			};
			const next = await sendsInOrder.current.send(
				sendLine(chatId) ?? newChatLine(epoch),
				async (line) => {
					await startOnComputer();
					return sendOnThisComputerOrServer({
						chatId: sendChatId,
						projectId: scope.projectId,
						harnessId: scope.harnessId,
						text: pending.text,
						modelId: resolvedModel,
						messageId: pending.messageId,
						variant: pending.variant,
						speed: pending.speed === "fast" ? "fast" : undefined,
						attachments: pending.attachments,
						serverOnly: serverOnlySendReason(pending),
						...(pending.localPlace && sendProjectId
							? {
									newChat: {
										projectId: sendProjectId,
										folder: pending.localPlace.folder,
									},
								}
							: {}),
						viaServer: (held) =>
							liveStart
								? Promise.reject(
										new Error(
											"This chat could not be started on that computer. Nothing was sent.",
										),
									)
								: persistentSend({
										attempt: (signal) =>
											sendTask({
												signal,
												data: {
													...scope,
													// The chat's own project, as this computer holds it.
													...(held?.projectId
														? { projectId: held.projectId }
														: {}),
													sessionId:
														scope.sessionId ?? view.agentSessionId ?? undefined,
													text: pending.text,
													modelId: resolvedModel,
													userMessageId: pending.messageId,
													...(pending.variant
														? { variant: pending.variant }
														: {}),
													...(pending.speed
														? {
																speed: pending.speed,
																fast: pending.speed === "fast",
															}
														: {}),
													...(pending.alternateContext !== undefined
														? { alternateContext: pending.alternateContext }
														: {}),
													...(pending.approvesPlan
														? { approvesPlan: true }
														: {}),
													...(pending.continueOn
														? { continueOn: pending.continueOn }
														: {}),
													...(pending.attachments?.length
														? { attachments: [...pending.attachments] }
														: {}),
													...(pending.baseBranch
														? { baseBranch: pending.baseBranch }
														: {}),
													...(pending.machineSize
														? { machineSize: pending.machineSize }
														: {}),
													...(pending.localPlace
														? {
																localPlace: {
																	deviceId: pending.localPlace.deviceId,
																	folder: pending.localPlace.folder,
																},
															}
														: {}),
													...(pending.environmentSetup
														? { environmentSetup: true }
														: {}),
												},
											}),
										landed: () => viewHoldingSend(pending, sendChatId),
										lost: connectionLost,
										repeatable: Boolean(sendChatId),
										onWaiting: () => {
											line.hold();
											markSendWaiting(pending, true);
											pending.onWaiting?.();
										},
										stopped: line.stopped,
										watchReturn: browserReturns,
									}).finally(() => markSendWaiting(pending, false)),
					});
				},
			);
			// The computer has the message but the chat could not be read after it: the
			// message stays shown and the chat is read until it holds it (sendConfirmer).
			const unread = "accepted" in next;
			const startedChatId = unread ? next.chatId : next.agentSessionId;
			if (unread) {
				sendsRef.current = sendsAccepted(sendsRef.current, pending.messageId);
				// The new chat got its id with this send: it is the open one from now
				// on, or nothing would read it and the page stayed on "Working on it…".
				const opens =
					epoch === sessionEpoch.current && !selectedSessionIdRef.current;
				if (opens) {
					pendingNewChatRef.current = false;
					createdChatId.current = next.chatId;
					selectedSessionIdRef.current = next.chatId;
					setSelectedSessionId(next.chatId);
				}
				if (epoch === sessionEpoch.current)
					setSession((current) => ({
						...current,
						...(opens ? { agentSessionId: next.chatId } : {}),
						items: current.items.map((item) =>
							item.kind === "userMessage" && item.id === pending.messageId
								? withoutSendingMarks(item)
								: item,
						),
					}));
			}
			if (!unread) {
				// A reply that holds neither the message nor a running turn means
				// no turn is behind the "Thinking": report it, never leave it.
				const outcome = sendReplyOutcome(next, pending.messageId);
				if (outcome.kind === "failed") throw new Error(outcome.message);
				if (outcome.kind === "await_sign_in") {
					// The saved sign-in was gone: show the code, send once it is entered.
					if (epoch === sessionEpoch.current)
						setSession((current) => ({
							...sessionWithoutFailedSend(
								current,
								pending.messageId,
								pending.previousTurnStatus,
							),
							connection: next.connection,
						}));
					pendingSendRef.current = pending;
					return;
				}
				applySessionView(epoch, next);
			}
			// A new chat that started on a computer: its place is the computer from now
			// on (the draft's cached cloud place would show Cloud as active for 30 s).
			if (pending.localPlace && startedChatId)
				queryClient.setQueryData(chatPlacementKey(startedChatId), {
					place: "device" as const,
					deviceId: pending.localPlace.deviceId,
					folder: pending.localPlace.folder,
				});
			if (liveStart) {
				// The chat lives on its computer only: this page's empty draft row on the
				// server is not needed and is removed (a failure leaves an empty draft).
				// A project that lives only on the computer has no server draft to remove
				// (asking showed "Couldn't delete the chat." after every new chat).
				const draftId = scope.sessionId ?? view.agentSessionId;
				if (draftId && draftId !== sendChatId)
					sessionViews.current.delete(draftId);
				if (
					draftId &&
					draftId !== sendChatId &&
					scope.projectId &&
					!isLocalProjectId(scope.projectId)
				) {
					removeChat.mutate({
						projectId: scope.projectId,
						sessionId: draftId,
					});
				}
				void queryClient.invalidateQueries({ queryKey: ["computer-list"] });
			}
			pending.settle("sent");
			// A local chat runs on this computer: claim it now, not at the next poll.
			if (parseLocalRouteId(resolvedModel)) desktopBridge()?.local?.wake();
		} catch (cause) {
			// Stopped while it waited its turn: never sent, so back to the box.
			if (cause instanceof SendStoppedError) {
				abandonSend(pending, null);
				return;
			}
			if (requested && (await sendLanded(pending, view))) {
				pending.settle("sent");
				return;
			}
			abandonSend(pending, publicFailureMessage(cause));
		} finally {
			setBusyChatIds((ids) => withoutBusyChat(ids, chatId));
			void refetchChats();
		}
	}
	deliverSendRef.current = deliverSend;

	/** Sign in or connect first; a ChatGPT device code holds the message until it is entered. */
	async function connectThenSend(pending: PendingSend) {
		const { epoch, chatId } = pending;
		setBusyChatIds((ids) => withBusyChat(ids, chatId));
		// The message shows while the chat connects (its machine may be waking);
		// the connected view replaces it, and the send adds it back as sent.
		if (epoch === sessionEpoch.current)
			setSession((current) => ({
				...current,
				items: itemsWithSentMessage(current.items, pending),
			}));
		let next: PublicCodexSession;
		try {
			// A connect that hangs returns the message instead of holding it.
			next = await withinTimeout(
				connect({ data: pending.scope }),
				SEND_TIMEOUT_MS,
				SEND_TIMEOUT_MESSAGE,
			);
			if (!next?.connection) throw new Error("Could not connect. Retry.");
		} catch (cause) {
			if (epoch === sessionEpoch.current)
				setSession((current) => ({
					...current,
					connection: {
						status: "failed",
						provider: pending.scope.harnessId,
						message: publicFailureMessage(cause),
					},
				}));
			abandonSend(pending, null);
			return;
		} finally {
			setBusyChatIds((ids) => withoutBusyChat(ids, chatId));
		}
		// Nothing is marked running yet, so the connect view (and its code) shows.
		applySessionView(epoch, next);
		const step = sendAfterConnect(next.connection);
		if (step === "await_sign_in") {
			pendingSendRef.current = pending;
			return;
		}
		if (step === "abandon") {
			// The composer names the block once it reads this view; a send that
			// raced ahead of it still says why it did not go.
			const block = composerSendBlock({
				harnessId: pending.scope.harnessId,
				blockers: next.sendBlockers,
				modelId: pending.modelId,
				availableModelIds: next.models.map((model) => model.id),
			});
			abandonSend(pending, block?.message ?? null);
			return;
		}
		await deliverSend(pending, next);
	}

	const activeChat = sidebarChats.find((chat) => chat.id === activeSessionId);
	const resizeOpenMachine = async (size: MachineSizeId) => {
		const projectId = selectedProject?.id;
		const sessionId = activeSessionId;
		if (!projectId || !sessionId) return;
		try {
			const { problem } = await resizeThreadMachine({
				data: { projectId, sessionId, size },
			});
			if (problem) return void toast(problem);
			queryClient.setQueryData(
				["agent-sessions", projectId],
				(chats: readonly SidebarChat[] | undefined) =>
					chats?.map((chat) =>
						chat.id === sessionId ? { ...chat, machineSize: size } : chat,
					),
			);
		} catch {
			toast("The machine was not changed. Try again.");
		}
	};
	/** The open thread's machine; a computer's project or thread has none here. */
	const composerMachine =
		!selectedProject ||
		isLocalProjectId(selectedProject.id) ||
		activeChat?.executionPlace === "device"
			? undefined
			: {
					size: (composerDraft ? null : activeChat?.machineSize) ?? null,
					onResize: resizeOpenMachine,
				};
	const ySquaredOpen = openChatIsSuperAgent({
		activeChat,
		activeSessionId,
		project: selectedProject,
	});
	const greeting =
		!followUpLayout &&
		!ySquaredOpen &&
		showFirstHello({
			projectCount: projects.data?.length ?? null,
			chatCount: allChatListsLoaded ? personalChatCount : null,
		});
	const paneLayout = followUpLayout ? "chat" : "empty";
	const splitRatio = inspectorSplitRatio({
		custom: customSplit,
		pane: inspectorPaneWidth({
			view: inspectorView,
			ySquared: ySquaredOpen,
		}),
	});
	const activeHead = ySquaredOpen
		? null
		: activeChat?.workingBranch ||
			(activeChat?.workspaceId
				? workspacePublicationBranch(activeChat.workspaceId)
				: null);
	const sessionPullRequests = listedPullRequests.filter(
		(pr) => Boolean(activeHead) && pr.head === activeHead,
	);
	// Until the live list is read, the header shows the PR this browser saw
	// last for the chat (the sidebar's saved PR), so it does not pop in.
	const savedChatPr =
		!pullRequestsRead &&
		(activeChat?.pr?.state === "open" || activeChat?.pr?.state === "draft")
			? activeChat.pr
			: null;
	const sessionPullRequest = sessionPullRequests[0];
	// The Overview's PR row likewise stands in from the saved PR until the live
	// list is read; readiness the save does not hold reads as not confirmed.
	const overviewPullRequests: readonly ListedPullRequest[] =
		pullRequestsRead || !activeChat?.pr || !activeHead
			? sessionPullRequests
			: [savedListedPullRequest(activeChat.pr, activeHead)];
	// The handoff's link stands in until the PR list has read it.
	const handedOffPullRequest =
		pullRequestHandoff?.state === "opened"
			? {
					number: pullRequestHandoff.number,
					url: pullRequestHandoff.url,
					draft: pullRequestHandoff.draft,
				}
			: undefined;
	// Thread names ("web-12"): the project's name and the thread's number, see thread-label.ts.
	const labelProjectName = selectedProject
		? projectDisplayName(selectedProject)
		: null;
	const activeThreadLabel =
		activeChat && activeChat.role !== "y2"
			? threadLabel(labelProjectName, activeChat)
			: null;
	const threadsKey = sidebarChats
		.map(
			(chat) =>
				`${chat.role === "y2" ? "y2" : ""}${chat.id}\u0000${chat.title}\u0000${chat.threadNumber ?? ""}`,
		)
		.join("\n");
	const repositoriesKey = projectRepositories
		.map((repository) => `${repository.fullName}#${repository.repositoryId}`)
		.join("\n");
	const pullRequestUrlsKey = listedPullRequests.map((pr) => pr.url).join("\n");
	// Chips in replies read these: the project's repository, its pull
	// requests (a `#12` that is one gets the PR icon) and its threads' labels.
	// biome-ignore lint/correctness/useExhaustiveDependencies: keyed by the strings above, so a render that changes nothing keeps every reply's markdown
	const referenceContext = useMemo<ReferenceContextValue>(
		() => ({
			defaultRepository: selectedProject?.fullName ?? null,
			pullRequests: new Set(
				listedPullRequests.flatMap((pr) => {
					const ref = pullRequestReference(pr.url);
					return ref ? [referenceKey(ref)] : [];
				}),
			),
			repositories: new Map(
				projectRepositories.flatMap((repository) =>
					repository.installationId && repository.repositoryId
						? [
								[
									repository.fullName.toLowerCase(),
									{
										installationId: repository.installationId,
										repositoryId: repository.repositoryId,
									},
								] as const,
							]
						: [],
				),
			),
			threads: threadDirectory(
				labelProjectName,
				sidebarChats.filter((chat) => chat.role !== "y2"),
			),
		}),
		[
			repositoriesKey,
			selectedProject?.fullName,
			labelProjectName,
			threadsKey,
			pullRequestUrlsKey,
		],
	);
	// "@" in the lead's composer offers the project's other threads by name.
	// biome-ignore lint/correctness/useExhaustiveDependencies: keyed by the strings above, so a render that changes no thread keeps the list
	const mentionThreads = useMemo(
		() =>
			sidebarChats.flatMap((chat) => {
				const name =
					chat.role === "y2" || chat.threadNumber == null
						? null
						: threadLabel(labelProjectName, chat);
				return name
					? [
							{
								id: chat.id,
								name,
								title: chat.title,
								threadNumber: chat.threadNumber,
							},
						]
					: [];
			}),
		[labelProjectName, threadsKey],
	);
	/**
	 * A pull request or issue chip was clicked: when the app can read its
	 * repository (reference-repository.ts) it
	 * shows in the side panel beside the chat (never switching chat; the chat
	 * that owns a pull request is offered there), else it opens on GitHub.
	 */
	function openReferenceInApp(detail: OpenReferenceDetail) {
		const fullName = `${detail.owner}/${detail.repo}`;
		const reachableKey = ["github", "repositories"];
		const connected = referenceRepository({
			fullName,
			project: selectedProject,
			projects: projects.data ?? [],
			reachable: queryClient.getQueryData<{
				repositories: RepositoryChoice[];
			}>(reachableKey)?.repositories,
		});
		if (!connected) {
			// In no project: GitHub's list says whether the app can read it. The
			// list is read once and kept; without it the link opens GitHub.
			const read = queryClient.getQueryState(reachableKey)?.status;
			if (read === "success" || read === "error") return;
			detail.handled = true;
			const onGitHub = () =>
				window.open(
					`https://github.com/${fullName}/${detail.kind === "pull-request" ? "pull" : "issues"}/${detail.number}`,
					"_blank",
					"noopener,noreferrer",
				);
			void queryClient
				.fetchQuery({
					queryKey: reachableKey,
					queryFn: () =>
						requestJson<{ repositories: RepositoryChoice[] }>(
							"/api/github/repositories",
						),
					staleTime: 5 * 60_000,
					retry: false,
				})
				.then(() => {
					const again = { ...detail, handled: false };
					openReferenceRef.current(again);
					if (!again.handled) onGitHub();
				}, onGitHub);
			return;
		}
		const key = referenceKey(detail);
		if (detail.kind === "number") {
			// A bare #12: a listed pull request is known; any other number is
			// read once (cached, the chip's own query), and GitHub opens only
			// when that read fails.
			if (
				listedPullRequests.some((pr) => {
					const ref = pullRequestReference(pr.url);
					return ref ? referenceKey(ref) === key : false;
				})
			) {
				openReferenceInApp({ ...detail, kind: "pull-request" });
				detail.handled = true;
				return;
			}
			if (!connected.installationId || !connected.repositoryId) return;
			detail.handled = true;
			void queryClient
				.fetchQuery(
					referenceKindQuery(
						{
							installationId: connected.installationId,
							repositoryId: connected.repositoryId,
						},
						detail.number,
					),
				)
				.then(
					(kind) => openReferenceInApp({ ...detail, kind, handled: false }),
					() =>
						window.open(
							`https://github.com/${detail.owner}/${detail.repo}/issues/${detail.number}`,
							"_blank",
							"noopener,noreferrer",
						),
				);
			return;
		}
		const pullRequest = listedPullRequests.find((pr) => {
			const ref = pullRequestReference(pr.url);
			return ref ? referenceKey(ref) === key : false;
		});
		const openInWorkPage = () => {
			const target = workItemsTarget(
				detail,
				workRepositories.some(
					(work) => work.repositoryId === connected.repositoryId,
				)
					? [connected]
					: [],
				Date.now(),
			);
			if (!target) return;
			detail.handled = true;
			setMemoryPageOpen(false);
			setWorkFocus(target.focus);
			setWorkPage(target.page);
		};
		const owner = pullRequest
			? sidebarChats.find((chat) => {
					if (chat.role === "y2") return false;
					const head =
						chat.workingBranch?.trim() ||
						(chat.workspaceId
							? workspacePublicationBranch(chat.workspaceId)
							: "");
					return (
						head !== "" &&
						(pullRequest.head === head || pullRequest.head.endsWith(`:${head}`))
					);
				})
			: undefined;
		const click = referenceClick({
			kind: detail.kind,
			owner: detail.owner,
			repo: detail.repo,
			number: detail.number,
			repository: connected,
			chatShowing: !workPage && !memoryPageOpen && !modPageKey,
			activeChatId: activeSessionId,
			chatPullRequest: sessionPullRequest,
			ownerChat: owner ? { id: owner.id, title: owner.title } : undefined,
		});
		if (click.action === "github") return;
		if (click.action === "work-page") return openInWorkPage();
		detail.handled = true;
		if (click.action === "own-pull-request") return openInspector("pr");
		openInspector(click.view);
		const shown = { ...click.item, at: Date.now() };
		const chatId = activeSessionId;
		setClickedReferences((current) => ({
			...(current.chatId === chatId ? current : {}),
			chatId,
			...(click.view === "pr" ? { pullRequest: shown } : { issue: shown }),
		}));
	}
	const chatReferences =
		clickedReferences.chatId === activeSessionId ? clickedReferences : {};
	const openReferenceRef = useRef(openReferenceInApp);
	openReferenceRef.current = openReferenceInApp;
	useEffect(() => {
		const listener = (event: Event) =>
			openReferenceRef.current(
				(event as CustomEvent<OpenReferenceDetail>).detail,
			);
		window.addEventListener(OPEN_REFERENCE_EVENT, listener);
		return () => window.removeEventListener(OPEN_REFERENCE_EVENT, listener);
	}, []);
	const headerPullRequest =
		sessionPullRequest ??
		handedOffPullRequest ??
		(savedChatPr
			? {
					number: savedChatPr.number,
					url: savedChatPr.url,
					draft: savedChatPr.state === "draft",
				}
			: undefined);
	const headerOpeningPullRequest =
		!headerPullRequest && pullRequestHandoff?.state === "opening";
	function connectHarness() {
		const epoch = sessionEpoch.current;
		const scope = sessionScope();
		const chatId = activeSessionId;
		setBusyChatIds((ids) => withBusyChat(ids, chatId));
		void connect({ data: scope })
			.then((next) => applySessionView(epoch, next))
			.catch((cause) => {
				if (epoch !== sessionEpoch.current) return;
				setSession((current) => ({
					...current,
					connection: {
						status: "failed",
						provider: harnessId,
						message: publicFailureMessage(cause),
					},
				}));
			})
			.finally(() => {
				setBusyChatIds((ids) => withoutBusyChat(ids, chatId));
			});
	}

	/** A memory's source chat, opened in its project; false when it is not listed. */
	function openMemoryChat(chatId: string) {
		const listed = projectChats.find((group) =>
			group.chats.some((chat) => chat.id === chatId),
		);
		if (!listed) return false;
		selectProject(listed.project.id);
		openChat(chatId);
		return true;
	}

	const [paletteOpen, setPaletteOpen] = useState(false);
	const modPaletteItems = useModPaletteItems();
	const [shortcutsOpen, setShortcutsOpen] = useState(false);
	const inspectorShortcutHint = useShortcutHint("toggleInspector");
	const chatPullRequestRepository = pullRequestPanelRepository({
		repositories: projectRepositories,
		chatPullRequest: sessionPullRequest,
	});
	/** Reads the chat's pull request ahead of its panel, so opening it is instant. */
	function prefetchChatPullRequest() {
		const pull = chatPullRequestRepository;
		if (pull?.number === undefined) return;
		prefetchPullRequestDetail(queryClient, { ...pull, number: pull.number });
	}
	const prefetchChatPullRequestRef = useRef(prefetchChatPullRequest);
	prefetchChatPullRequestRef.current = prefetchChatPullRequest;
	// The Overview's pull request card is a click from the panel: read it ahead.
	const overviewPullRequestKey =
		inspectorOpen && inspectorView === "overview"
			? sessionPullRequest &&
				`${sessionPullRequest.repositoryId}:${sessionPullRequest.number}`
			: undefined;
	useEffect(() => {
		if (overviewPullRequestKey) prefetchChatPullRequestRef.current();
	}, [overviewPullRequestKey]);

	function openSettings() {
		setSettingsSection(undefined);
		setSettingsOpen(true);
	}

	/** Opens the view, or closes the panel when it already shows it (VS Code's Ctrl+`). */
	function toggleInspectorView(view: ToolsView) {
		if (inspectorOpen && inspectorView === view) toggleInspectorPanel();
		else openInspector(view);
	}

	function openSidebarChat(chatId: string | undefined) {
		if (chatId && chatId !== activeSessionId) openMemoryChat(chatId);
	}

	function stopOpenTurn() {
		noteUiAction("stop");
		const scope = sessionScope();
		const chatId = activeSessionId;
		const epoch = sessionEpoch.current;
		// The stopped turn ends idle; accept that view even if the
		// live progress stream never reports the stop, and ignore the
		// running views sent before the stop settled.
		// With Main at rest only its helpers stop: no turn of it is ending, and
		// one it starts next must show.
		if (turnRunning) stopRequestedFor.current = chatId ?? null;
		setStoppingChatId(chatId ?? null);
		// Stopped on click: the composer is free at once, the partial answer
		// stays with its "Stopped" notice. The server's settled view replaces
		// these items when it arrives.
		setSession((current) =>
			current.agentSessionId && current.agentSessionId !== chatId
				? current
				: sessionStoppedByUser(current, Date.now()),
		);
		// The turn settles on the server after this answers; keep
		// listening so its settled transcript shows without a reload.
		if (chatId) setWakeWatch({ sessionId: chatId, since: Date.now() });
		// A turn that runs on this computer alone is stopped here (no server holds
		// it); any other chat is stopped the server's way, as before.
		const stopNow = () =>
			(chatId ? stopLocalOnlyTurn(chatId) : Promise.resolve(false)).then(
				(handled) =>
					handled
						? refetchOpenSession.current()
						: stopTurn({ data: scope }).then((next) =>
								// The server answers an empty draft for a chat it holds no record
								// of (a chat only this computer holds): that view is never the
								// open chat's, so it must not replace it.
								!chatId ||
								sessionViewAppliesToOpenChat({
									openChatId: chatId,
									agentSessionId: next.agentSessionId,
								})
									? applySessionView(epoch, next)
									: refetchOpenSession.current(),
							),
			);
		// Messages waiting to be sent go back to the box; one on its way right now
		// can start its turn after this Stop, so it is stopped again behind it.
		if (chatId) sendsInOrder.current.stop(sendLine(chatId) ?? chatId, stopNow);
		else sendsInOrder.current.stop(newChatLine(epoch), async () => {});
		void stopNow()
			.catch((cause) => {
				// The stop never reached the server: show the chat as it is.
				if (stopRequestedFor.current === chatId)
					stopRequestedFor.current = null;
				toast.error(publicFailureMessage(cause));
				refetchOpenSession.current();
			})
			.finally(() => {
				setStoppingChatId((id) => (id === chatId ? null : id));
				void refetchChats();
			});
	}

	function copyLastReply() {
		const text = lastAgentMessageText(childTaskPublicItems(session.items));
		if (!text) return;
		navigator.clipboard.writeText(text).then(
			() => toast.success("Copied the last reply."),
			() => toast.error("Couldn't copy to the clipboard."),
		);
	}

	const turnRunning = session.turnStatus === "running";
	useGlobalShortcuts({
		commandPalette: () => setPaletteOpen((open) => !open),
		searchSidebar: () => {
			setProjectsOpen(true);
			window.dispatchEvent(new Event(FOCUS_SIDEBAR_SEARCH_EVENT));
		},
		shortcuts: () => setShortcutsOpen((open) => !open),
		openSettings,
		toggleSidebar: () => setProjectsOpen((open) => !open),
		toggleInspector: () => toggleInspectorPanel(),
		toggleTerminal: () => toggleInspectorView("terminal"),
		toggleDesktop: () => toggleInspectorView("desktop"),
		openPullRequest: () => {
			if (chatPullRequestRepository) openInspector("pr");
		},
		newChat: () => startNewChat(),
		previousChat: () =>
			openSidebarChat(
				adjacentChatId(sidebarChatIdsInOrder(), activeSessionId, -1),
			),
		nextChat: () =>
			openSidebarChat(
				adjacentChatId(sidebarChatIdsInOrder(), activeSessionId, 1),
			),
		jumpToChat: (index) => openSidebarChat(sidebarChatIdsInOrder()[index]),
		copyLastReply,
		focusComposer: () => document.getElementById(COMPOSER_INPUT_ID)?.focus(),
		modelPicker: () => document.getElementById(MODEL_PICKER_ID)?.click(),
		stop: () => {
			if (turnRunning) stopOpenTurn();
		},
	});

	const paletteItems: CommandPaletteItem[] = [
		{
			id: "new-chat",
			group: "Actions",
			label: "New chat",
			shortcut: "newChat",
			run: () => startNewChat(),
		},
		{
			id: "toggle-sidebar",
			group: "Actions",
			label: "Toggle left sidebar",
			shortcut: "toggleSidebar",
			run: () => setProjectsOpen((open) => !open),
		},
		{
			id: "toggle-inspector",
			group: "Actions",
			label: "Toggle right panel",
			shortcut: "toggleInspector",
			run: () => toggleInspectorPanel(),
		},
		{
			id: "terminal",
			group: "Actions",
			label: "Open terminal",
			shortcut: "toggleTerminal",
			run: () => openInspector("terminal"),
		},
		{
			id: "desktop",
			group: "Actions",
			label: "Open desktop",
			shortcut: "toggleDesktop",
			run: () => openInspector("desktop"),
		},
		{
			id: "pr",
			group: "Actions",
			label: "Open pull request",
			shortcut: "openPullRequest",
			disabled: !chatPullRequestRepository,
			run: () => openInspector("pr"),
		},
		{
			id: "issues",
			group: "Actions",
			label: "Open issues",
			disabled: !chatPullRequestRepository,
			run: () => openInspector("issues"),
		},
		{
			id: "side",
			group: "Actions",
			label: "Open side chat",
			disabled: !session.agentSessionId,
			run: () => openInspector("side"),
		},
		{
			id: "diff",
			group: "Actions",
			label: "Open diff",
			run: () => openInspector("diff"),
		},
		{
			id: "files",
			group: "Actions",
			label: "Open files",
			run: () => openInspector("files"),
		},
		{
			id: "memory",
			group: "Actions",
			label: "Open memory",
			run: openMemoryPage,
		},
		{
			id: "model",
			group: "Actions",
			label: "Choose model",
			shortcut: "modelPicker",
			run: () => document.getElementById(MODEL_PICKER_ID)?.click(),
		},
		{
			id: "copy-reply",
			group: "Actions",
			label: "Copy last reply",
			shortcut: "copyLastReply",
			disabled: !lastAgentMessageText(childTaskPublicItems(session.items)),
			run: copyLastReply,
		},
		{
			id: "stop",
			group: "Actions",
			label: "Stop the running turn",
			shortcut: "stop",
			disabled: !turnRunning,
			run: stopOpenTurn,
		},
		{
			id: "add-project",
			group: "Actions",
			label: "Add project",
			run: openAddProject,
		},
		{
			id: "settings",
			group: "Actions",
			label: "Open settings",
			shortcut: "openSettings",
			run: openSettings,
		},
		{
			id: "shortcuts",
			group: "Actions",
			label: "Keyboard shortcuts",
			shortcut: "shortcuts",
			run: () => setShortcutsOpen(true),
		},
		...modPaletteItems,
		...projectChats.flatMap(({ project, chats: listed }) =>
			listed.map(
				(chat): CommandPaletteItem => ({
					id: `chat:${chat.id}`,
					group: "Chats",
					label: chat.title,
					detail: projectDisplayName(project),
					run: () => openSidebarChat(chat.id),
				}),
			),
		),
		...(projects.data ?? []).map(
			(project): CommandPaletteItem => ({
				id: `project:${project.id}`,
				group: "Projects",
				label: projectDisplayName(project),
				run: () => selectProject(project.id),
			}),
		),
	];

	return (
		<SavedDefaultBranchesContext.Provider value={savedDefaultBranches}>
			<HeldForSetupContext.Provider value={heldProjects}>
				<WorkspaceContexts
					setup={setupIndicatorShown}
					reference={referenceContext}
				>
					<div className="workspace-shell">
						<CommandPalette
							open={paletteOpen}
							onOpenChange={setPaletteOpen}
							items={paletteItems}
						/>
						<ShortcutHelpDialog
							open={shortcutsOpen}
							onOpenChange={setShortcutsOpen}
						/>
						<ProjectSidebar
							projects={projects.data ?? []}
							projectsLoading={projects.isPending}
							selectedProjectId={selectedProject?.id}
							onSelectProject={selectProject}
							expanded={shownProjectsOpen}
							onToggle={() => setProjectsOpen((open) => !open)}
							onAddProject={openAddProject}
							localRows={sidebarLocalRows}
							// A browser cannot archive a chat on a computer: no button for one.
							onArchiveLocal={computersLive ? undefined : archiveLocal}
							onArchiveSuperAgent={archiveSuperAgent}
							onRenameChat={renameLocal}
							renameableChatIds={localHeldChatIds}
							computersLive={computersLive}
							chats={visibleSidebarChats(sidebarChats, activeSessionId)}
							selectedChatId={activeSessionId}
							busyChatIds={busyChatIds}
							openTurnStatus={openTurnStatus}
							hasUserMessage={hasUserMessage}
							onSelectChat={openChat}
							onOpenChatPullRequest={(projectId, chatId) => {
								if (projectId && projectId !== selectedProject?.id)
									selectProject(projectId);
								openChat(chatId);
								openInspector("pr");
							}}
							onNewChat={startNewChat}
							onDeleteChat={deleteChat}
							canArchiveChat={
								computersLive
									? (chatId) => !computerChatDeviceId(chatId)
									: undefined
							}
							onDeleteProject={removeProject}
							onOpenSettings={openSettings}
							projectChats={projectChats.map((group) => ({
								...group,
								chats: visibleSidebarChats(group.chats, activeSessionId),
							}))}
							onSelectChatInProject={(projectId, chatId) => {
								selectProject(projectId);
								openChat(chatId);
							}}
							onOpenWorkItems={(kind) => {
								modFullPage.close();
								setMemoryPageOpen(false);
								setWorkFocus(null);
								setWorkPage(kind);
								if (compact) setProjectsOpen(false);
							}}
							workItemsActive={workPage}
							waitingOnYou={waitingOnYou}
							onWorkItemsIntent={() => {
								void import("./work-items-page");
							}}
							onOpenMemory={() => {
								openMemoryPage();
								if (compact) setProjectsOpen(false);
							}}
							memoryActive={memoryPageOpen}
							onChatIntent={(chatId) => readAheadChat(chatId, true)}
							onProjectIntent={(projectId) => {
								readAheadProjectStatus(queryClient, projectId);
								const latest = queryClient.getQueryData<readonly SidebarChat[]>(
									["agent-sessions", projectId],
								)?.[0];
								if (latest) readAheadChat(latest.id);
							}}
							onMemoryIntent={() => {
								prefetchMemoryPage(queryClient);
								void loadMemoryPageView().catch(() => undefined);
							}}
							renderedAtMs={renderedAtMs}
							savedPins={savedPins}
							account={account}
						/>
						{cloudAsk && userId ? (
							<Suspense fallback={null}>
								<CloudConsentDialog
									userId={userId}
									onContinue={cloudAsk.proceed}
									onCancel={cloudAsk.cancel}
								/>
							</Suspense>
						) : null}
						{settingsOpen || settingsReady ? (
							<Suspense fallback={null}>
								<ProjectSettings
									onSetUpEnvironment={startProjectSetup}
									onSessionReady={(opened) => {
										// The session is a chat already: it opens like any other.
										setSettingsOpen(false);
										void openSessionChat(opened);
									}}
									codexUsage={session.usage}
									open={settingsOpen}
									projectId={selectedProject?.id}
									projects={projects.data ?? []}
									selectedProject={selectedProject}
									onProjectAdded={(project) => {
										selectProject(project.id);
										void projects.refetch();
									}}
									onSignOut={() => {
										void signOut();
									}}
									onClose={() => {
										setSettingsOpen(false);
										setReplaceKeyId(undefined);
									}}
									initialSection={settingsSection}
									replaceKeyId={replaceKeyId}
								/>
							</Suspense>
						) : null}
						<UsageWarningBanner
							turnRunning={session?.turnStatus === "running"}
						/>
						<ChatRefreshingContext.Provider value={refreshingChat}>
							<main
								ref={setWorkspaceMainElement}
								className="workspace-main"
								data-memory-page={memoryPageOpen ? "true" : undefined}
								data-work-page={workPage ? "true" : undefined}
								data-mod-page={modPageKey ? "true" : undefined}
								inert={layoutCompact && shownProjectsOpen}
								data-can-expand-inspector={
									inspectorOpen && !layoutCompact && !inspectorCompact
								}
							>
								{refreshingChat &&
								!memoryPageOpen &&
								!workPage &&
								!modPageKey ? (
									<span className="chat-updating" role="status">
										Updating…
									</span>
								) : null}
								{inspectorOpen && !layoutCompact && !inspectorCompact ? (
									<button
										type="button"
										className="workspace-sidebar-toggle workspace-inspector-expand"
										data-control="right-panel-expand"
										aria-label={
											inspectorExpanded
												? "Restore split view"
												: "Expand workspace"
										}
										title={
											inspectorExpanded
												? "Restore split view"
												: "Expand workspace"
										}
										onClick={() => setInspectorExpanded((value) => !value)}
									>
										{inspectorExpanded ? (
											<Minimize2 size={16} />
										) : (
											<Maximize2 size={16} />
										)}
									</button>
								) : null}
								{browserIndicator ? (
									<button
										type="button"
										className="workspace-sidebar-toggle browser-in-use"
										aria-label="Agent is using the browser"
										title="Agent is using the browser. Open it."
										onClick={() => openInspector("browser")}
									>
										<Monitor size={16} aria-hidden="true" />
									</button>
								) : null}
								<button
									type="button"
									className="workspace-sidebar-toggle workspace-inspector-toggle"
									data-control="right-panel-toggle"
									aria-label={
										inspectorOpen ? "Close right sidebar" : "Open right sidebar"
									}
									title={titleWithShortcut(
										inspectorOpen
											? "Close right sidebar"
											: "Open right sidebar",
										inspectorShortcutHint,
									)}
									aria-expanded={inspectorOpen}
									aria-controls="workspace-inspector"
									onClick={toggleInspectorPanel}
								>
									<PanelRight size={16} />
								</button>
								{modPageKey ? <ModFullPage /> : null}
								{memoryPageOpen ? (
									<Suspense fallback={null}>
										<MemoryPage
											view={memoryView}
											onViewChange={setMemoryView}
											projects={projects.data}
											focus={memoryFocus}
											onOpenChat={openMemoryChat}
										/>
									</Suspense>
								) : null}
								{workPage ? (
									<Suspense fallback={null}>
										<WorkItemsPage
											kind={workPage}
											focus={workFocus}
											repositories={workRepositories}
											chatsOf={(repositoryId) =>
												pullRequestChatsByRepository.get(repositoryId) ??
												new Map<string, PullRequestChat>()
											}
											issueChatsOf={(repositoryId) =>
												issueChatsByRepository.get(repositoryId) ??
												new Map<number, PullRequestChat>()
											}
											onOpenChat={openChat}
											harnessId={harnessId}
											modelId={session.listedModelId}
											currentSessionId={activeSessionId}
											onChatStarted={(sessionId, projectId) => {
												if (projectId && projectId !== selectedProject?.id)
													selectProject(projectId);
												void refetchChats();
												openChat(sessionId);
											}}
										/>
									</Suspense>
								) : null}
								<WorkspacePanes
									open={inspectorOpen}
									compact={singlePane}
									ratio={splitRatio}
									view={inspectorView}
									layout={paneLayout}
									onResize={setCustomSplit}
									onReset={() => setCustomSplit(null)}
								>
									<section
										className="welcome-panel"
										aria-label="Get started"
										data-layout={paneLayout}
										inert={singlePane && inspectorOpen}
										aria-hidden={singlePane && inspectorOpen}
									>
										{followUpLayout ? (
											<div className="session-title-row" data-slot="header">
												<div
													className="session-title-copy"
													data-control="header-title"
												>
													<ChatHeaderTitle
														superAgent={ySquaredOpen}
														listedTitle={listedTitle}
														sessionTitle={sessionTitle}
													/>
													{activeThreadLabel && !ySquaredOpen ? (
														<span
															className="thread-id"
															data-control="header-thread-id"
															title="This thread's id: use it to mention the thread"
														>
															{activeThreadLabel}
														</span>
													) : null}
													{activeChat?.workingBranch && !ySquaredOpen && (
														<span
															className="session-title-meta"
															title="This chat's branch: each turn that changes code is committed and pushed here"
														>
															{activeChat.workingBranch}
														</span>
													)}
													{headerPullRequest && (
														<a
															className="session-title-meta"
															href={headerPullRequest.url}
															title="Open the pull request here; Ctrl or ⌘ click opens GitHub"
															onClick={(event) => {
																if (
																	event.button !== 0 ||
																	event.metaKey ||
																	event.ctrlKey ||
																	event.shiftKey ||
																	event.altKey
																)
																	return;
																event.preventDefault();
																openInspector("pr");
															}}
															target="_blank"
															rel="noreferrer"
														>
															{headerPullRequest.draft ? "Draft PR" : "PR"} #
															{headerPullRequest.number}
														</a>
													)}
													{headerOpeningPullRequest && (
														<span
															className="session-title-meta session-title-pending"
															role="status"
														>
															<LoaderCircle
																size={12}
																className="workspace-status-spin"
																aria-hidden="true"
															/>
															{OPENING_PULL_REQUEST_TEXT}
														</span>
													)}
												</div>
											</div>
										) : inspectorOpen ? null : (
											<div className="session-title-row session-title-row-empty">
												<div className="session-title-copy" />
											</div>
										)}
										<div className="welcome-content" data-layout={paneLayout}>
											{followUpLayout ? null : (
												// A mod may draw the new-thread screen above the composer (mod-parts.ts).
												<ModPart
													partKey="new-thread"
													input={(capabilities) =>
														newThreadInput(
															selectedProject
																? projectDisplayName(selectedProject)
																: null,
															capabilities.includes("threads.read")
																? modPage.threads()?.list()
																: undefined,
														)
													}
													maxHeight={720}
												>
													{null}
												</ModPart>
											)}
											<GuardedSessionLauncher
												chatKey={activeSessionId ?? "new-session"}
												onReloadChat={() => refetchOpenSession.current()}
												onOpenImportedChat={openImportedChat}
												onOpenSettings={(section, keyId) => {
													setReplaceKeyId(keyId);
													setSettingsSection(section);
													setSettingsOpen(true);
												}}
												setupPlaceholder={setupPlaceholder}
												branchless={ySquaredOpen}
												machine={composerMachine}
												greeting={greeting}
												headlineNote={
													greeting && selectedProject
														? (send) => (
																<FirstProjectNote
																	key={selectedProject.id}
																	project={selectedProject}
																	onSend={send}
																/>
															)
														: undefined
												}
												projectComputer={projectComputer}
												openChatMoved={openChatMoved && !composerDraft}
												mentionThreads={mentionThreads}
												emptyState={
													ySquaredOpen
														? (_send, welcome) => (
																<YSquaredEmptyState
																	{...(welcome ? { welcome } : {})}
																/>
															)
														: greeting && !selectedProject
															? (_send, _welcome, waiting) => (
																	<FirstHello
																		accountName={account?.name}
																		projects={projects.data ?? []}
																		waiting={waiting}
																		onChooseRepository={openRepositoryPicker}
																		onOpenedFolder={(project) =>
																			selectProject(project.id)
																		}
																		onCarryOn={carryOnImported}
																	/>
																)
															: undefined
												}
												setupHold={
													heldView && selectedProject
														? {
																messageId: heldView.messageId,
																render: (showMessage) => (
																	<HeldForSetupMessage
																		projectId={selectedProject.id}
																		text={heldView.text}
																		showMessage={showMessage}
																		failed={heldFailed}
																		{...(heldView.stored
																			? {
																					onEdit: (text: string) =>
																						void editQueuedMessage(
																							heldView.messageId,
																							text,
																						),
																					onRemove: () =>
																						removeQueuedMessage(
																							heldView.messageId,
																						),
																				}
																			: {})}
																		actions={{
																			pending: heldSetup.isPending,
																			onRetry: () => heldSetup.mutate("retry"),
																			onSendAnyway: () =>
																				heldSetup.mutate("plain"),
																			...(heldView.startsNewChat
																				? {
																						onSetUpWithAgent:
																							setUpHeldWithAgent,
																					}
																				: {}),
																		}}
																	/>
																),
															}
														: undefined
												}
												prefill={
													composerPrefill?.send &&
													autoSendEpochRef.current !== sessionEpoch.current
														? undefined
														: composerPrefill
												}
												onPrefillSent={() => setComposerPrefill(undefined)}
												onSetUpEnvironment={() =>
													selectedProject &&
													startProjectSetup(selectedProject.id)
												}
												initialDraft={
													recoveryDraft?.id === session.agentSessionId
														? recoveryDraft.prompt
														: ""
												}
												onRecovered={async (id, prompt, items) => {
													const projectId = selectedProject?.id;
													if (!projectId) return;
													setRecoveryDraft({ id, prompt: prompt ?? "" });
													sessionViews.current.delete(id);
													// A restore of this chat shows its transcript now; the
													// full reload below can take a while (it reconnects).
													const restored = sessionViewAfterRecovery(
														currentSessionRef.current,
														{ id, items },
													);
													if (restored) setSession(restored);
													else openChat(id);
													const epoch = sessionEpoch.current;
													try {
														const next = await getCodexSession({
															data: { projectId, sessionId: id, harnessId },
														});
														if (epoch !== sessionEpoch.current) return;
														rememberSessionView(next);
														setSession(next);
														await refetchChats();
														await agentTasks.refetch();
													} catch (cause) {
														// The recovery itself is done; live updates catch up.
														console.warn(
															"Reloading the recovered chat failed.",
															cause,
														);
													}
												}}
												childTasks={agentTasks.data ?? []}
												olderHelperItems={{
													loadingId: olderHelperLoading,
													onLoad: loadOlderHelperItems,
												}}
												backgroundRuns={backgroundRuns}
												waits={chatWaits.waits}
												onCancelWait={chatWaits.cancel}
												onCommandStopped={() => refetchOpenSession.current()}
												memoryActions={memoryActions}
												key={composerKey.current.key}
												onDraftStarted={prewarmOpenChat}
												loadedCatalog={initialChatView?.side?.catalog}
												session={session}
												busy={composerBusy}
												listedTitle={composerDraft ? undefined : listedTitle}
												opening={
													!composerDraft &&
													loadingChatId !== null &&
													loadingChatId === activeSessionId
												}
												harnessId={harnessId}
												onHarnessIdChange={(id) => {
													if (session.turnStatus === "running") return;
													chatHarness.picked(id);
												}}
												onConnect={connectHarness}
												onSend={rememberSend(
													withCloudConsent((text, modelId, options) => {
														askForFinishNotifications();
														noteMessageSent();
														const epoch = sessionEpoch.current;
														const previousTurnStatus = session.turnStatus;
														// A running chat keeps the follow-up. Clearing its id here is
														// what opened a second thread.
														const openChatId = openChatForSend({
															shownChatId:
																session.agentSessionId ?? activeSessionId,
															selectedChatId: selectedSessionIdRef.current,
															createdChatId: createdChatId.current,
														});
														const target = composerSubmitTarget({
															newChatDraft: composerDraftRef.current,
															openChatId,
															turnStatus: session.turnStatus,
															// startNewChat asked for the chat's id and it has not landed.
															chatBeingCreated:
																creatingChatEpoch.current ===
																sessionEpoch.current,
														});
														if (
															target.waitForChat &&
															creatingChatEpoch.current ===
																sessionEpoch.current &&
															!isTurnRunning(session.turnStatus) &&
															chatCreation.current
														) {
															// The new chat's id is being made: this message waits for it
															// (the composer keeps showing it as sent), then goes the usual way.
															return sendAfterChatCreated({
																creation: chatCreation.current.promise,
																retry: () =>
																	composerSendRef.current?.(
																		text,
																		modelId,
																		options,
																	),
															}).then((result) => {
																if (result === "unsent")
																	toast("Could not open the chat. Try again.");
																return result;
															});
														}
														if (target.waitForChat) {
															toast(
																"This chat is still opening. Send that message again in a moment.",
															);
															return Promise.resolve("unsent");
														}
														// It moved to the cloud, and no list names its project there yet:
														// this computer's project cannot take it.
														if (
															!target.startsNewChat &&
															openChatMoved &&
															!movedTo &&
															isLocalProjectId(selectedProject?.id)
														) {
															void queryClient.invalidateQueries({
																queryKey: ["agent-sessions"],
															});
															toast(
																"This chat is still opening in the cloud. Send that message again in a moment.",
															);
															return Promise.resolve("unsent");
														}
														// The new-chat draft starts a new chat. Forget the previously open
														// one first: applySessionView drops updates while the draft flag is
														// set or when they belong to a different open chat.
														const startsNewChat = target.startsNewChat;
														if (startsNewChat) {
															pendingNewChatRef.current = true;
															composerDraftRef.current = false;
															selectedSessionIdRef.current = undefined;
															setComposerDraft(false);
															setProjectPickerOpen(false);
															setSelectedSessionId(undefined);
															setSession((current) => ({
																...current,
																agentSessionId: null,
																items: [],
															}));
														}
														const scope = startsNewChat
															? { ...sessionScope(), sessionId: undefined }
															: {
																	...sessionScope(),
																	...(target.sessionId
																		? { sessionId: target.sessionId }
																		: {}),
																	...(movedTo ? { projectId: movedTo } : {}),
																};
														if (!startsNewChat && openChatMoved) {
															if (activeSessionId)
																sentAfterMove.current.add(activeSessionId);
															if (movedTo) followMovedChat(movedTo);
														}
														const chatId = startsNewChat
															? undefined
															: (target.sessionId ?? activeSessionId);
														const messageId =
															options?.userMessageId ?? crypto.randomUUID();
														// Every send in the chat project setup opened says so
														// (a failed first send is retried flagged too).
														const environmentSetup =
															environmentSetupEpochRef.current === epoch;
														const setupStatus =
															projectSetup.data === null
																? "missing"
																: projectSetup.data?.status;
														// Only the setup request waits for the environment (the
														// server holds it in its chat); a task goes at once.
														// A local chat works in a folder on this computer: the cloud
														// environment never holds it.
														const localSend =
															parseLocalRouteId(modelId) !== null;
														const heldForSetup =
															!localSend &&
															Boolean(selectedProject) &&
															setupStatus !== "missing" &&
															sendWaitsForSetup(setupStatus, {
																environmentSetup,
																approvesPlan: options?.approvesPlan,
																continueOn: options?.continueOn,
															});
														return new Promise<ComposerSendResult>((settle) => {
															const pending: PendingSend = {
																epoch,
																scope,
																chatId,
																startsNewChat,
																previousTurnStatus,
																messageId,
																text,
																modelId,
																...(options?.reasoningId
																	? { variant: options.reasoningId }
																	: {}),
																...(options?.speed
																	? { speed: options.speed }
																	: {}),
																...(options?.alternateContext !== undefined
																	? {
																			alternateContext:
																				options.alternateContext,
																		}
																	: {}),
																...(options?.approvesPlan
																	? { approvesPlan: true }
																	: {}),
																...(options?.continueOn
																	? { continueOn: options.continueOn }
																	: {}),
																...(options?.attachments?.length
																	? { attachments: options.attachments }
																	: {}),
																...(options?.baseBranch
																	? { baseBranch: options.baseBranch }
																	: {}),
																...(options?.machineSize
																	? { machineSize: options.machineSize }
																	: {}),
																...(options?.localPlace
																	? { localPlace: options.localPlace }
																	: {}),
																...(environmentSetup
																	? { environmentSetup: true }
																	: {}),
																...(heldForSetup ? { heldForSetup: true } : {}),
																...(options?.onWaiting
																	? { onWaiting: options.onWaiting }
																	: {}),
																settle,
															};
															// A project with no environment record yet: held in this
															// tab until there is one (the server cannot store it).
															// Otherwise a send during setup, or after a failed setup,
															// goes to the server, which keeps it in the chat.
															if (
																selectedProject &&
																setupStatus === "missing" &&
																!localSend
															) {
																if (heldForSetupRef.current)
																	abandonSend(heldForSetupRef.current, null);
																heldForSetupRef.current = pending;
																setHeldForSetup(new Set([selectedProject.id]));
																setHeldMessage({
																	projectId: selectedProject.id,
																	messageId: pending.messageId,
																	text: pending.text,
																	startsNewChat: pending.startsNewChat,
																});
																return;
															}
															// A newer send replaces one still waiting for sign-in.
															if (pendingSendRef.current)
																abandonSend(pendingSendRef.current, null);
															if (
																session.connection.status === "authenticated" ||
																localSend
															) {
																// A new chat's first message never falls back to the old chat.
																void deliverSend(
																	pending,
																	startsNewChat
																		? { ...session, agentSessionId: null }
																		: session,
																);
																return;
															}
															void connectThenSend(pending);
														});
													}),
												)}
												onStop={stopOpenTurn}
												olderItems={
													session.hasOlderItems
														? {
																loading: olderLoading,
																onLoad: loadOlderItems,
															}
														: undefined
												}
												onReaderAtEnd={onReaderAtEnd}
												stopping={
													!!activeSessionId &&
													stoppingChatId === activeSessionId
												}
												onRemoveQueued={removeQueuedMessage}
												onEditQueued={editQueuedMessage}
												onSendQueued={(messageId, text) => {
													noteUiAction("queued-send");
													const epoch = sessionEpoch.current;
													const chatId = activeSessionId;
													const previous = session.items.find(
														(item) => item.id === messageId,
													);
													releasedQueued.current.add(messageId);
													setSession((current) => ({
														...current,
														items: current.items.map((item) =>
															item.kind === "userMessage" &&
															item.id === messageId
																? {
																		...item,
																		...(text ? { text } : {}),
																		released: true as const,
																	}
																: item,
														),
													}));
													const scope = sessionScope();
													void changeQueuedOnComputer(chatId, {
														act: "send",
														messageId,
														...(text ? { text } : {}),
													})
														.then((there) => {
															if (there) {
																if (epoch === sessionEpoch.current)
																	refetchOpenSession.current();
																return;
															}
															return releaseQueued({
																data: {
																	...scope,
																	messageId,
																	...(text ? { text } : {}),
																},
															}).then((next) =>
																applyActionAnswer(epoch, chatId, next),
															);
														})
														.catch((cause) => {
															toast.error(publicFailureMessage(cause));
															releasedQueued.current.delete(messageId);
															if (!previous || epoch !== sessionEpoch.current)
																return;
															setSession((current) => ({
																...current,
																items: current.items.map((item) =>
																	item.id === messageId ? previous : item,
																),
															}));
														})
														// Reads from before the press have landed by then; a press that
														// was lost on the way can be made again.
														.finally(() =>
															window.setTimeout(
																() => releasedQueued.current.delete(messageId),
																PRESS_SETTLES_MS,
															),
														);
												}}
												onOpenInspector={openInspector}
												onOpenFile={openMentionedFile}
												onOpenCanvas={openCanvas}
												projects={projects.data ?? []}
												selectedProject={selectedProject}
												onSelectProject={(id) => {
													selectProject(id);
													setProjectPickerOpen(false);
												}}
												projectPickerOpen={projectPickerOpen}
												onProjectPickerOpenChange={setProjectPickerOpen}
												projectPickerAdding={projectPickerAdding}
												onProjectPickerAddingChange={setProjectPickerAdding}
											/>
											{projects.error && !projects.data && (
												<p role="alert">
													Unable to load projects.{" "}
													<button
														type="button"
														onClick={() => void projects.refetch()}
													>
														Retry
													</button>
												</p>
											)}
										</div>
									</section>
									<div className="inspector-frame">
										<WorkspaceInspector
											local={localFiles}
											localPending={
												computerChat &&
												(chatPlacement.isPending ||
													(desktopBridge() !== null && thisComputer === null))
											}
											onOpenView={openInspector}
											onBrowserIndicator={setBrowserIndicator}
											onComputer={computerChat}
											overviewIcon={
												ySquaredOpen ? <YSquaredMark size={16} /> : undefined
											}
											sideChat={
												session.agentSessionId ? (
													<SideChat
														projectId={selectedProject?.id}
														parent={session}
														parentTurnStatus={session.turnStatus}
														harnessId={harnessId}
														onHarnessIdChange={(id) => {
															if (session.turnStatus === "running") return;
															chatHarness.picked(id);
														}}
														onConnect={connectHarness}
														onOpenInspector={openInspector}
														onOpenFile={openMentionedFile}
														projects={projects.data ?? []}
														selectedProject={selectedProject}
														loadedCatalog={initialChatView?.side?.catalog}
													/>
												) : undefined
											}
											key={activeSessionId ?? "new-session"}
											collapsed={!inspectorOpen}
											activeView={inspectorView}
											onActiveViewChange={(view) => {
												setInspectorView(view);
											}}
											fileChanges={fileChanges}
											selectedFilePath={selectedFilePath}
											onSelectFilePath={setSelectedFilePath}
											canvases={canvases}
											canvasFocus={canvasFocus}
											onCanvasFocusChange={setCanvasFocus}
											onCanvasCompose={composeFromCanvas}
											desktop={desktop}
											desktopBusy={desktopBusy}
											projectId={selectedProject?.id}
											sessionId={activeSessionId}
											harnessId={harnessId}
											modelId={session.listedModelId}
											onReviewStarted={(sessionId) => {
												void refetchChats();
												openChat(sessionId);
											}}
											onStartDesktop={() => requestDesktop()}
											onViewIntent={intendView}
											pullRequest={chatPullRequestRepository}
											pullRequestChats={pullRequestChats}
											onOpenChat={openChat}
											pullRequestReference={chatReferences.pullRequest}
											issueReference={chatReferences.issue}
											onOpenReferenceChat={(chatId) => {
												// The old click, now asked for: that chat, on its pull request.
												openChat(chatId);
												openInspector("pr");
											}}
											onOpenIssuePullRequest={(issue, number) => {
												const match = /github\.com\/([^/]+)\/([^/]+)\//.exec(
													issue.url,
												);
												if (!match?.[1] || !match[2]) return;
												openReferenceInApp({
													kind: "pull-request",
													owner: match[1],
													repo: match[2],
													number,
													handled: false,
												});
											}}
											pullRequestSummary={
												sessionPullRequest
													? listedPullRequestSummary(sessionPullRequest)
													: undefined
											}
											overview={
												// Y² works on nothing itself: its overview is the project's threads.
												ySquaredOpen && selectedProject ? (
													<YOverview
														projectId={selectedProject.id}
														// A computer's project: its chats as that computer lists them.
														listed={
															isLocalProjectId(selectedProject.id)
																? projectChats.find(
																		(group) =>
																			group.project.id === selectedProject.id,
																	)?.chats
																: undefined
														}
														pullRequests={listedPullRequests}
														projectName={labelProjectName ?? undefined}
														onOpenPullRequest={(row) => {
															if (row.threadId !== activeSessionId)
																openChat(row.threadId);
															openInspector("pr");
														}}
														live={inspectorOpen}
														renderedAtMs={renderedAtMs}
														onOpenThread={openChat}
													/>
												) : (
													<WorkspaceOverview
														onComputer={chatOnComputer}
														place={chatPlace}
														tasks={agentTasks.data ?? []}
														items={session.items}
														changes={fileChanges}
														repository={selectedProject?.fullName}
														desktop={desktop}
														turnRunning={isTurnRunning(session.turnStatus)}
														onOpen={openInspector}
														onIntent={intendView}
														pullRequests={overviewPullRequests}
													/>
												)
											}
										/>
									</div>
								</WorkspacePanes>
							</main>
						</ChatRefreshingContext.Provider>
					</div>
				</WorkspaceContexts>
			</HeldForSetupContext.Provider>
		</SavedDefaultBranchesContext.Provider>
	);
}
