import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowUp, Square, Target } from "lucide-react";
import {
	type KeyboardEvent,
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
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { connectedProviderId } from "#/domain/agent-connection";
import type { OpenedSessionView } from "#/domain/agent-sessions-view";
import type { OpenFile } from "#/domain/edited-file-panel";
import {
	modelsOfPlace,
	type NewChatPlace,
	newChatGoesWhereChosen,
	placeOfPickedModel,
} from "#/domain/new-chat-place";
import { shownNextSuggestion } from "#/domain/next-suggestion";
import { modelMismatch } from "#/domain/quiet-failure";
import { noteModelLook } from "#/features/app/quiet-model-look";
import { modRuntime, useModSlots } from "../mods/mod-host";
import { modPage } from "../mods/mod-page";
import { LowMemoryCard, useLowMemoryQuestion } from "./low-memory-card";
import { useLocalSuggestion, useSuggestionsOn } from "./next-suggestion-client";

// Shown only while the agent holds the person's Mac (desktop app, computer use on).
const ComputerUseBanner = lazy(
	() => import("../local-devices/computer-use-banner"),
);

import {
	activeMention,
	insertMention,
	MAIN_MENTION_ID,
	type MentionAgent,
	type MentionThread,
	mentionAgents,
	mentionMatches,
	threadMentionAgents,
} from "#/domain/agent-mentions";
import {
	agentPanelRows,
	type BackgroundRun,
	helperIdentities,
	LEAD_ROW_ID,
} from "#/domain/agent-panel";
import {
	type AgentProviderId,
	agentProviderById,
} from "#/domain/agent-provider";
import { parseSteering } from "#/domain/agent-steering";
import { recordedContextUsage } from "#/domain/api-progress";
import { isClaudeCommandId } from "#/domain/background-command";
import {
	chatOwnModelId,
	composerFallbackModel,
	composerModelForChat,
	draftBecomesChat,
} from "#/domain/chat-composer-model";
import { localOnlySendPlace } from "#/domain/chat-place-toggle";
import {
	type AgentTaskActivity,
	helperHasOlderItems,
} from "#/domain/child-task-activity";
import { isClaudeCodeRoute, runsClaudeCode } from "#/domain/claude-code-route";
import {
	composerDraftKey,
	createDraftSaver,
	type DraftSaver,
	draftWithPrefill,
	loadComposerDraft,
	saveComposerDraft,
} from "#/domain/composer-drafts";
import { composerProjectNotice } from "#/domain/composer-project";
import { chosenContextWindow } from "#/domain/context-window-option";
import { desktopBridge } from "#/domain/desktop-bridge";
import { desktopErrorMessage } from "#/domain/desktop-errors";
import {
	type AllowChatFolderResult,
	type ChatFolderProblem,
	type FirstSendStep,
	prepareFirstSend,
} from "#/domain/first-send-folder";
import {
	folderForProject,
	localFolderChoice,
	projectForFolder,
	readFolderProjects,
} from "#/domain/folder-project";
import { activeGoal } from "#/domain/goal-notice";
import {
	canResumeDisconnectedFollowUp,
	composerCanStartSignIn,
	composerSendIsEnabled,
	connectionFailureIsSignIn,
	harnessRequiresAccountLogin,
	selectedHarnessIsConnected,
} from "#/domain/harness-access";
import {
	enterMayWait,
	type HeldEnter,
	heldEnterStep,
} from "#/domain/held-enter";
import { MAIN_NAME } from "#/domain/helper-names";
import { SessionItemId } from "#/domain/ids";
import {
	shortcutMatches,
	titleWithShortcut,
} from "#/domain/keyboard-shortcuts";
import type { ListedModel } from "#/domain/listed-model";
import { listedModelDisplayName } from "#/domain/listed-model";
import {
	computerAttachmentRefusal,
	folderNeedsSignInHere,
	folderProjectNeedsComputer,
	folderProjectSendRefusal,
} from "#/domain/live-computer-send";
import {
	choiceForChat,
	cloudChoiceBlock,
	composerComputers,
	unlessStalePairing,
	whereItRunsView,
	withLiveFolders,
} from "#/domain/local-capabilities";
import { isLocalProjectId } from "#/domain/local-chat-reads";
import { localConnection } from "#/domain/local-connection";
import { localOnlyActive } from "#/domain/local-first-active";
import { newChatFolderProject } from "#/domain/local-projects";
import {
	composerChatRanLocally,
	composerModelPlaces,
	modelAfterMoveToCloud,
	parseLocalRouteId,
	ySquaredComposerKind,
} from "#/domain/local-route";
import {
	DEFAULT_MACHINE_SIZE,
	type MachineSizeId,
} from "#/domain/machine-size";
import {
	type IncomingAttachment,
	safeAttachmentName,
} from "#/domain/message-attachment";
import { FAILOVER_CONTINUE_TEXT } from "#/domain/model-failover";
import {
	MOVE_ASK_NO_REPOSITORY_TEXT,
	MOVE_ASK_TEXT,
	moveCallMovedTheChat,
	movedToCloudToast,
} from "#/domain/move-to-cloud";
import {
	isLargePaste,
	isPastedText,
	nextPastedTextNumber,
} from "#/domain/pasted-text";
import {
	cloudProjectOfFolder,
	type Project,
	projectRepositoryName,
} from "#/domain/projects";
import { type PushCardState, pushResultNotice } from "#/domain/push-approval";
import {
	CONTINUE_WAIT_MS,
	continueOnStep,
	type PlanModel,
} from "#/domain/rejected-key";
import {
	draftWithReturned,
	type ReturnedMessage,
	returnedMessages,
} from "#/domain/returned-message";

/** Why a card is not answered on this computer: the app holds no request for it. */
const PUSH_NOT_HELD_HERE = "This card is not held on this computer.";
const LOCAL_PUSH_UNAVAILABLE_TEXT = "This push card is no longer available.";

import { secretsAnsweredText } from "#/domain/secret-request";
import {
	blockedSendAttempt,
	type ComposerSendBlock,
	composerSendBlock,
	NO_MODEL_BLOCK,
} from "#/domain/send-blocked";
import { sendTakesPress } from "#/domain/send-press";
import {
	dropWaitingMessage,
	keepWaitingMessage,
	readWaitingMessage,
	waitingMessageStep,
} from "#/domain/send-when-ready";
import {
	continuedChatAwaitsMessage,
	isQueuedUserMessage,
	lastUserMessageText,
	type PushApprovalItem,
	type SessionItem,
	type SessionTurnStatus,
	sendsNotInView,
	sessionUsesFollowUpLayout,
	visibleSessionItems,
} from "#/domain/session-item";
import {
	type SideChatParentPlace,
	sideChatPicker,
	slashCommandOpensSideChat,
} from "#/domain/side-chat";
import {
	COMPACT_COMMAND_TEXT,
	composerSlashCommands,
	exactSlashCommand,
	expandProjectCommand,
	parseSlashDraft,
	type SlashCommand,
	slashMenuCommands,
} from "#/domain/slash-command";
import { messageCountStorage, recordMessageSent } from "#/domain/star-prompt";
import {
	displayTurnStatus,
	queuedMessagesShownAsSent,
	turnSavingChanges,
} from "#/domain/turn-saving";
import { hubTopic } from "#/domain/user-hub";
import { questionActionsState } from "#/domain/user-question";
import type { SettingsSection } from "#/domain/workspace-settings";
import { displayWelcome, welcomeOnlyText } from "#/domain/y-default";
import {
	withoutClaudeCodeModels,
	Y_SQUARED_CLAUDE_CODE_NOTE,
} from "#/domain/y-squared";
import { captureAnalytics } from "#/features/analytics/client";
import { noteFirstStep } from "#/features/analytics/first-steps";
import { noteSendStopped } from "#/features/analytics/send-stopped";
import { startInteraction } from "#/features/analytics/web-vitals";
import {
	useHydrated,
	useHydrating,
	useTypedBeforeHydration,
} from "#/features/app/first-paint";
import {
	currentShortcutPlatform,
	keyFocusOf,
	useShortcutHint,
} from "#/features/app/keyboard-shortcuts";
import { useHoldNewBuildReload } from "#/features/app/new-build-reload";
import { authClient } from "#/features/auth/client";
import { COMPUTER_LIST_KEY } from "#/features/local-devices/computer-list-query";
import { FirstSendFolderChoice } from "#/features/local-devices/first-send-folder-choice";
import {
	ChatPlace,
	chatPlacementKey,
	useChatPlacement,
} from "#/features/local-devices/local-chat-place";
import { LocalFolderChip } from "#/features/local-devices/local-folder-chip";
import {
	useComputers,
	useUnpairWhenUnknown,
} from "#/features/local-devices/use-computers";
import { useLiveComputerFolders } from "#/features/local-devices/use-live-computer-folders";
import { useLocalChats } from "#/features/local-devices/use-local-chats";
import {
	WHERE_CLOUD,
	WhereItRuns,
} from "#/features/local-devices/where-it-runs";
import { useAllowedFolders } from "#/features/local-import/use-session-scan";
import { useEnsureFolderProject } from "#/features/projects/open-folder";
import type { PublicCodexSession } from "#/server/services/codex-workspace-session";
import type { OpenChatSide } from "#/server/services/open-chat-side";
import { useLocalChatPrivate } from "../analytics/use-local-chat-private";
import type { CanvasFocus } from "../canvas/canvas-open-context";
import { DictationButton } from "../dictation/dictation-button";
import { useDictation } from "../dictation/use-dictation";
import { ChangeAppCard } from "../mods/change-app-card";
import { useCustomizationOn } from "../mods/customization-flag";
import {
	closeFirstChatCard,
	takesFirstChatCard,
} from "../onboarding/first-chat-card";
import { saveDefaultBranchPushFn } from "../workspace/default-branch-push.fn";
import { listProjectCommandsFn } from "../workspace/explorer.fn";
import { saveProjectSecretFn } from "../workspace/project-secrets.fn";
import {
	pollUnlessPushed,
	useHubDelivery,
	useHubRead,
} from "../workspace/user-hub-store";
import { AgentIcon } from "./agent-icon";
import { AgentPanel } from "./agent-panel";
import {
	getConversationForkStatus,
	getConversationRecoveryPoints,
	restoreConversationPoint,
	retryConversationForkFn,
	sendHelperMessage,
} from "./agent-session.fn";
import { attachOrName } from "./attach-by-path";
import { attachmentLimitError, encodeAttachments } from "./attachment-encoding";
import {
	FileTile,
	PastedTextTile,
	pastedFileText,
	pastedTextFile,
	sentFileFields,
} from "./attachment-tile";
import {
	chatModelChoice,
	composerHarnessOf,
	followedModelChange,
	noteChatModelChoice,
	noteFollowedModelChange,
} from "./chat-model-choices";
import { chatSideKeys } from "./chat-side-queries";
import { getClaudeSubscription } from "./claude-subscription.fn";
import { ContextUsage } from "./context-usage";
import {
	ConversationRecovery,
	ConversationRecoverySlot,
	refreshRecoveredWorkspace,
} from "./conversation-recovery";
import { defaultLocalModel } from "./default-to-this-computer";
import { carriesFiles, droppedFiles } from "./dropped-files";
import { ComposerSignIn } from "./harness-login";
import { MODEL_PICKER_ID } from "./harness-picker";
import {
	type ComposerChoice,
	readComposerChoice,
	writeComposerChoice,
} from "./last-composer-choice";
import { LOCAL_ENTRIES_CHANGED } from "./local-titles";
import { MachineSizePicker } from "./machine-size-picker";
import type { MemoryMarkerActions } from "./memory-markers";
import { MentionPopover } from "./mention-popover";
import {
	type ComposerSpeed,
	composerListedModels,
	preferredSessionModelId,
	resolveReasoningLevel,
	sessionModelsFromListed,
} from "./model-capabilities";
import { getAgentModelCatalog } from "./model-catalog.fn";
import { NewChatHeadline } from "./new-chat-headline";
import { pastedImages } from "./pasted-images";
import { readPastedTextFn } from "./pasted-text.fn";
import { useMarkPlanLimitFromSwitches } from "./plan-usage";
import { ProjectContext } from "./project-context";
import { ProjectPicker } from "./project-picker";
import {
	cancelPushApprovalFn,
	claimLocalPushFn,
	pushApprovalStatusFn,
	pushApprovedChangeFn,
	settleLocalPushFn,
} from "./push-approval.fn";
import { QueuedTray } from "./queued-tray";
import { rejectedKeyWayOn, useRejectedKey } from "./rejected-key";
import { SendBlockStep } from "./send-block-step";
import { SessionControls } from "./session-controls";
import {
	computerChatDeviceId,
	endReadyOnComputer,
	isLiveComputer,
	noteChatModel,
	noteChatMovedToCloud,
	readyOnComputer,
	stopCommandOnComputer,
} from "./session-source";
import { SessionTimeline } from "./session-timeline";
import { showChatModel } from "./shown-chat-model";
import { SideChatFrame, useSideChat } from "./side-chat-panel";
import { SlashCommandPalette } from "./slash-command-palette";
import { useStableCallback } from "./stable-callbacks";
import { TaskInput } from "./task-input";
import {
	useCodexCatalog,
	useRecheckCodexCatalogOnUnavailable,
} from "./use-codex-catalog";
import { type ChatWait, WakeLines } from "./wake-lines";

type InspectorView = "files" | "diff" | "terminal" | "desktop" | "side";

const ATTACHMENTS_ONLY_TEXT = "See the attached files.";

export const COMPOSER_INPUT_ID = "composer-draft";
const SIDE_COMPOSER_INPUT_ID = "side-chat-draft";

/** How long typing pauses before the draft is saved for a reload. */
const DRAFT_SAVE_DELAY_MS = 300;

/**
 * How a composer send ended. `unsent` returns the message to this composer;
 * `unsentElsewhere` means the user had moved to another chat, whose composer
 * must not receive it.
 */
export type ComposerSendResult = "sent" | "unsent" | "unsentElsewhere";

const NO_MENTION_THREADS: readonly MentionThread[] = [];

/** What a chat that stopped is asked when its person presses Continue or Try again. */
const CONTINUE_TEXT = "Continue where you left off.";

/** Until the page's first composer has mounted (never reset: a page load starts over). */
let pageOpening = true;

export function SessionLauncher({
	session,
	busy,
	harnessId: pageHarnessId,
	onHarnessIdChange,
	onSend,
	onConnect,
	onStop,
	onOpenInspector,
	onOpenFile,
	onOpenCanvas,
	onRecovered,
	initialDraft = "",
	prefill,
	onPrefillSent,
	onSetUpEnvironment,
	childTasks = [],
	projects,
	selectedProject,
	projectComputer,
	openChatMoved = false,
	onSelectProject,
	listedTitle,
	opening = false,
	projectPickerOpen,
	onProjectPickerOpenChange,
	projectPickerAdding,
	onProjectPickerAddingChange,
	memoryActions,
	stopping,
	onRemoveQueued,
	onEditQueued,
	onSendQueued,
	backgroundRuns,
	waits = [],
	onCancelWait,
	onCommandStopped,
	onDraftStarted,
	onOpenImportedChat,
	olderItems,
	onReaderAtEnd,
	olderHelperItems,
	loadedCatalog,
	variant = "main",
	parentPlace,
	setupHold,
	onOpenSettings,
	setupPlaceholder,
	branchless = false,
	machine,
	greeting = false,
	headlineNote,
	emptyState,
	mentionThreads = NO_MENTION_THREADS,
}: {
	/**
	 * The project's other threads, offered after the agents when the person
	 * types "@" in the lead's composer. A thread is named by its readable
	 * name ("ytimesy-12"); the agent that reads the message learns which
	 * thread is meant and can reach it.
	 */
	mentionThreads?: readonly MentionThread[];
	/** A chat without a branch of its own (Y²): no branch pill or picker. */
	branchless?: boolean;
	/** The thread's own machine in the cloud; absent where none can be picked. */
	machine?: {
		/** Its saved size; null when it takes the project's. */
		readonly size: MachineSizeId | null;
		/** Asks for another size; settles once the thread has it or was refused it. */
		readonly onResize: (size: MachineSizeId) => Promise<void>;
	};
	/** The account is new: without a project the empty state asks for the first one. */
	greeting?: boolean;
	/** One line about the project under the headline; it may send a message. */
	headlineNote?: (send: (text: string) => void) => ReactNode;
	/**
	 * Drawn instead of the transcript while the chat has no messages; `send`
	 * sends a message the way the message box does. `waiting`: a message was
	 * sent and waits in the box for a project.
	 */
	emptyState?: (
		send: (text: string) => void,
		welcome: string | undefined,
		waiting: boolean,
	) => ReactNode;
	/** The project's setup runs in the background: the empty composer says so. */
	setupPlaceholder?: string | null;
	/** Opens Settings at a section: the fix a blocked send points to. */
	onOpenSettings?: (
		section: SettingsSection,
		/** Opens that API key's Replace form there. */
		replaceKeyId?: string,
	) => void;
	/**
	 * A sent message waiting for the project's setup: drawn after the
	 * transcript, with the message itself unless the transcript has it.
	 */
	setupHold?: {
		readonly messageId: string;
		readonly render: (showMessage: boolean) => ReactNode;
	};
	/**
	 * "side": the composer beside Main in a side chat. Same transcript,
	 * composer and controls, without the project picker, helpers or /side.
	 */
	variant?: "main" | "side";
	/**
	 * Side chat only: where Main runs. A side chat of a chat on a computer
	 * runs there and lists that computer's models only (sideChatPicker).
	 */
	parentPlace?: SideChatParentPlace;
	/** The chat holds turns before those shown; they load as the reader scrolls up. */
	olderItems?: { readonly loading: boolean; readonly onLoad: () => void };
	/** The reader is at the chat's end, or has left it (SessionTimeline onReaderAtEnd). */
	onReaderAtEnd?: (atEnd: boolean) => void;
	/**
	 * A helper is read as its last page: its view loads older items as the
	 * reader nears the top (`loadingId` is the helper being read).
	 */
	olderHelperItems?: {
		readonly loadingId: string | null;
		readonly onLoad: (helperId: string) => void;
	};
	/**
	 * The model catalog the server read with the page's open chat: shown
	 * until the browser's own read of it lands, so the model button keeps
	 * its name and width as the page loads.
	 */
	loadedCatalog?: OpenChatSide["catalog"];
	/** The draft went from empty to some text (a new chat starts its machine then). */
	onDraftStarted?: () => void;
	/** A session chosen in the Continue dialog was imported: open its chat. */
	onOpenImportedChat?: (chatId: string) => void;
	/** Background commands this chat started (their read model), shown as list rows. */
	backgroundRuns?: readonly BackgroundRun[];
	/** What this chat waits to be woken for (use-chat-waits.ts). */
	waits?: readonly ChatWait[];
	onCancelWait?: (id: string) => void;
	/** A command left running was stopped: the chat is read again. */
	onCommandStopped?: () => void;
	/** Memory lines recalled or saved by this chat's turns: open, undo, check. */
	memoryActions?: MemoryMarkerActions;
	/** The user pressed Stop and the server has not settled the turn yet. */
	stopping?: boolean;
	/** Takes back a message still waiting behind the running turn. */
	onRemoveQueued?: (messageId: string) => void;
	/** Replaces a waiting message's text. */
	onEditQueued?: (messageId: string, text: string) => void;
	/** Delivers a waiting message after the current step, or now if the turn ended. */
	onSendQueued?: (messageId: string, text?: string) => void;
	session: PublicCodexSession;
	busy: boolean;
	harnessId: AgentProviderId;
	onHarnessIdChange: (id: AgentProviderId) => void;
	onSend: (
		text: string,
		modelId: string,
		options?: {
			readonly reasoningId?: string;
			readonly speed?: ComposerSpeed;
			/** The route's alternate context window; every send states it. */
			readonly alternateContext?: boolean;
			readonly approvesPlan?: boolean;
			/** Continue on the fallback route the user approved after an outage. */
			readonly continueOn?: string;
			readonly userMessageId?: string;
			readonly attachments?: readonly IncomingAttachment[];
			/** The branch a new chat starts from, when the person picked one. */
			readonly baseBranch?: string;
			/** A new chat's machine size, when the person picked one. */
			readonly machineSize?: MachineSizeId;
			/** A new local chat: the computer and the folder it works in. */
			readonly localPlace?: {
				readonly deviceId: string;
				readonly folder: string;
				/** A chat only this computer holds, on its first message: the folder's project it becomes part of. */
				readonly projectId?: string;
			};
			/** The message waits for the connection. */
			readonly onWaiting?: () => void;
		},
	) => Promise<ComposerSendResult> | undefined;
	onConnect: () => void;
	onStop: () => void;
	onOpenInspector: (view: InspectorView) => void;
	onOpenFile?: OpenFile;
	/** Opens a canvas card's canvas in the right panel (Main's timeline only). */
	onOpenCanvas?: (focus: CanvasFocus) => void;
	onRecovered?: (
		sessionId: string,
		prompt: string | null,
		items: readonly SessionItem[] | null,
	) => Promise<void>;
	initialDraft?: string;
	/**
	 * Text put in the message box whenever `at` changes. With `send` it goes
	 * by itself once the chat can take it, without passing through the box
	 * (the setup's request), as `messageId` when given. With `append` it
	 * goes after what is already typed instead of replacing it.
	 */
	prefill?: {
		readonly text: string;
		readonly at: number;
		readonly send?: boolean;
		readonly messageId?: string;
		readonly append?: boolean;
	};
	/** A `send` prefill went (or showed why it cannot); the page drops it. */
	onPrefillSent?: () => void;
	onSetUpEnvironment?: () => void;
	childTasks?: readonly AgentTaskActivity[];
	projects: Project[];
	selectedProject?: Project;
	/**
	 * In a browser, the selected project is one of the person's computers': that
	 * computer, and the project's folder by the opaque id its list gave. A new
	 * chat there starts on that computer, in that folder.
	 */
	projectComputer?: { readonly deviceId: string; readonly folder: string };
	/** The open chat moved to the cloud: its next message goes to the project the cloud has it in. */
	openChatMoved?: boolean;
	onSelectProject: (id: string) => void;
	listedTitle?: string;
	/** An opened chat whose read has not landed: it holds the chat layout, not the new-chat one. */
	opening?: boolean;
	projectPickerOpen?: boolean;
	onProjectPickerOpenChange?: (open: boolean) => void;
	/** The picker shows the add-project flow. */
	projectPickerAdding?: boolean;
	onProjectPickerAddingChange?: (adding: boolean) => void;
}) {
	/** Where the person put this new chat (new-chat-place.ts); null before a choice, and once it has a message. */
	const [chosenPlace, setNewChatPlace] = useState<NewChatPlace | null>(() =>
		// Drawn again for a chat a computer's model was picked in.
		parseLocalRouteId(chatModelChoice(session.agentSessionId, "api"))
			? { kind: "computer", deviceId: null }
			: null,
	);
	const newChatPlace = session.items.some((item) => item.kind === "userMessage")
		? null
		: chosenPlace;
	// A chat on a computer is on ytimesy's own harness, whatever the page is on
	// (an account's sign-in that lands late moves the page's).
	const harnessId = newChatPlace?.kind === "computer" ? "api" : pageHarnessId;
	useEffect(() => {
		if (harnessId !== pageHarnessId) onHarnessIdChange(harnessId);
	}, [harnessId, pageHarnessId, onHarnessIdChange]);
	const harnessReady = selectedHarnessIsConnected(
		session.connection,
		harnessId,
	);
	const canResumeFollowUp = canResumeDisconnectedFollowUp({
		harnessId,
		connection: session.connection,
		turnStatus: session.turnStatus,
		snapshotAvailable: session.snapshotAvailable,
	});
	const composerReady = (harnessReady && session.canSend) || canResumeFollowUp;
	// The same list while nothing it is made of changed: every model list below
	// follows it, and the composer's model is checked again when those change.
	const listedCatalog = useMemo(
		() =>
			session.models.length > 0
				? session.models
				: session.listedModelId
					? [
							{
								id: session.listedModelId,
								label:
									listedModelDisplayName(session.listedModelId) ||
									session.listedModelId,
							},
						]
					: [],
		[session.models, session.listedModelId],
	);
	const loadCatalog = useServerFn(getAgentModelCatalog);
	const identity = authClient.useSession();
	const queryClient = useQueryClient();
	useEffect(() => {
		if (
			!identity.data?.user.id ||
			connectedProviderId(session.connection) !== harnessId ||
			// Codex's list is the account's own saved copy (use-codex-catalog).
			harnessId === "codex" ||
			session.models.length === 0
		)
			return;
		queryClient.setQueryData(
			["agent-model-catalog", identity.data.user.id, harnessId],
			session.models,
		);
	}, [
		identity.data?.user.id,
		harnessId,
		session.connection,
		session.models,
		queryClient,
	]);
	const otherCatalog = useQuery({
		queryKey: ["agent-model-catalog", identity.data?.user.id, harnessId],
		enabled: Boolean(identity.data?.user.id) && harnessId !== "codex",
		queryFn: () => loadCatalog({ data: { provider: harnessId } }),
		staleTime: 60_000,
		placeholderData:
			loadedCatalog?.harnessId === harnessId ? loadedCatalog.models : undefined,
	});
	// Codex: the saved copy of the account's list; one shared read, re-asked
	// only on a real trigger (see codex-catalog-store).
	const codexCatalog = useCodexCatalog();
	const codexQuery = codexCatalog.query;
	const codexStandIn =
		loadedCatalog?.harnessId === harnessId ? loadedCatalog.models : undefined;
	const catalog: {
		data: readonly ListedModel[] | undefined;
		isError: boolean;
		isPending: boolean;
		isFetched: boolean;
		isPlaceholderData: boolean;
		refetch: () => unknown;
	} =
		harnessId === "codex"
			? {
					data: (codexQuery.data as ListedModel[] | undefined) ?? codexStandIn,
					isError: codexQuery.isError,
					isPending: codexQuery.isPending && !codexStandIn,
					// A saved copy is data that was really read, just not now.
					isFetched: codexQuery.isFetched || codexQuery.data !== undefined,
					isPlaceholderData: codexQuery.data === undefined && !!codexStandIn,
					refetch: () => codexQuery.refetch(),
				}
			: otherCatalog;
	// Y² has no machine for the Claude CLI: the Claude models are offered to
	// it only when the user has a Claude runner box (one flag on the Claude
	// subscription view the picker already reads, not a request of its own).
	const loadClaudeView = useServerFn(getClaudeSubscription);
	const claudeView = useQuery({
		queryKey: ["claude-subscription"],
		queryFn: () => loadClaudeView(),
		staleTime: 30_000,
		enabled: branchless,
	});
	// Only an answer that says no hides Claude for Y² (and shows the note):
	// "not loaded yet" (a phone on a slow network) used to show it on every
	// visit, and a check that failed kept it. A send is still refused by the
	// server when there really is no runner.
	const withoutClaudeCode =
		branchless &&
		claudeView.data !== undefined &&
		!(claudeView.data.enabled && claudeView.data.ySquaredRunner);
	// Local chats (docs/local-execution.md): this computer's models, offered
	// beside the cloud's to a new chat and alone to a chat that runs here.
	const localChats = useLocalChats();
	const ensureFolderProject = useEnsureFolderProject();
	// The chat's model (chat-composer-model.ts): the one it was last sent on or
	// set to in this page, else the one its view names.
	const agentChange = followedModelChange(session.agentSessionId, session);
	const [modelId, setModelId] = useState(
		() =>
			agentChange?.modelId ||
			chatModelChoice(
				session.agentSessionId,
				harnessId,
				session.listedModelAt,
			) ||
			session.listedModelId,
	);
	/** A new chat's choice before it has an id (its draft). */
	const draftChoice = useRef<{
		harnessId: string;
		modelId: string;
		/** The draft's first message went on it. */
		sent: boolean;
	} | null>(null);
	/** The computer whose models the composer offers now (target, below). */
	const targetIdRef = useRef<string | null>(null);
	/** The harness the next pick is for: the composer's, or the one the same click switched to. */
	const pickHarness = useRef(harnessId);
	pickHarness.current = harnessId;
	/**
	 * Sets the composer's model as this chat's choice, kept when the chat opens
	 * again. A model of this computer runs on ytimesy's own harness (a pick from
	 * another harness's section switches the harness in the same click).
	 */
	function chooseModel(id: string, forHarness?: AgentProviderId) {
		const harness =
			forHarness ?? (parseLocalRouteId(id) ? "api" : pickHarness.current);
		if (session.agentSessionId)
			noteChatModelChoice(session.agentSessionId, harness, id);
		else
			draftChoice.current = id
				? { harnessId: harness, modelId: id, sent: false }
				: null;
		setNewChatPlace((before) =>
			// The other harness was picked, its model not yet: that one is the cloud's.
			!id && harness === "codex"
				? { kind: "cloud" }
				: placeOfPickedModel({
						modelId: id,
						deviceId: targetIdRef.current,
						before,
					}),
		);
		setModelId(id);
	}
	// The app opens a chat before its first message: "new" is no message yet.
	const newChat =
		!session.agentSessionId ||
		!session.items.some((item) => item.kind === "userMessage");
	const ranLocally =
		Boolean(session.agentSessionId) &&
		composerChatRanLocally({
			listedModelId: session.listedModelId || null,
			selectedModelId: modelId,
			newChat,
		});
	// The model a chat with messages runs on, as its view names it.
	const ownModelId = chatOwnModelId({
		listedModelId: session.listedModelId,
		hasMessages: !newChat,
		harnessId,
		connectedHarness: connectedProviderId(session.connection),
	});
	const sideOnComputer = variant === "side" && parentPlace?.place === "device";
	// Where a new chat may run: Cloud or a paired computer (this one read from
	// the app, the others as they last reported; any browser sees them).
	// A side chat reads them only to list its parent's computer.
	const computersQuery = useComputers(variant !== "side" || sideOnComputer);
	const localChatsOff = computersQuery.data?.enabled === false;
	// Where an open chat runs: read for a chat whose model ran locally, and for
	// any chat that already has messages once local chats are on, so the
	// place toggle can move it either way.
	const placementWanted =
		ranLocally ||
		branchless ||
		(variant !== "side" && !newChat && computersQuery.data?.enabled === true);
	const placement = useChatPlacement(session.agentSessionId, placementWanted);
	/** It ran on a computer and is in the cloud now (never guessed: chatRunsHere). */
	const movedToCloud =
		placement.data?.place === "cloud" && placement.data.moved === true;
	// A chat only this computer holds works in its folder. Its first message
	// allows that folder (the app checks it is still there and not too broad);
	// only a folder that cannot be used brings the short choice below.
	const localOnlyFolder =
		placement.data?.place === "device" && placement.data.localOnly
			? placement.data.folder
			: null;
	const allowedFolders = useAllowedFolders(localOnlyFolder !== null);
	const [folderChoice, setFolderChoice] = useState<{
		readonly reason: ChatFolderProblem;
		readonly message: string;
	} | null>(null);
	const [folderNote, setFolderNote] = useState<string | null>(null);
	// The folder the person chose instead, used by the next send.
	const folderOverride = useRef<{
		readonly folder: string;
		readonly note: string | null;
	} | null>(null);
	// A chat on a computer is private: replay stops and error text is withheld.
	// A side chat of a chat on a computer is a local chat too.
	useLocalChatPrivate(
		ranLocally || placement.data?.place === "device" || sideOnComputer,
	);
	// A pairing the server does not know (database reset, computer removed)
	// counts as not paired, and the app unpairs itself.
	useUnpairWhenUnknown(localChats, computersQuery.data);
	const here = useMemo(
		() => unlessStalePairing(localChats, computersQuery.data),
		[localChats, computersQuery.data],
	);
	// A local-only user's computers keep no folder on the server: a browser takes
	// them from each computer's own live list.
	const liveFolders = useLiveComputerFolders(computersQuery.data);
	const computers = useMemo(
		() =>
			composerComputers(
				withLiveFolders(
					computersQuery.data?.enabled ? computersQuery.data.devices : [],
					liveFolders,
				),
				here,
			),
		[computersQuery.data, here, liveFolders],
	);
	const [placePick, setPlacePick] = useState<string | null>(null);
	const chatDeviceId =
		placement.data?.place === "device" ? placement.data.deviceId : null;
	// A Y² never moves: a computer's keeps its own model and computer, the
	// cloud one its cloud models, and neither offers a place switch.
	const ySquaredKind = ySquaredComposerKind({
		ySquared: branchless && variant !== "side",
		listedModelId: session.listedModelId || null,
		chatPlace: placement.data?.place ?? null,
	});
	// The computer whose models and folders the composer offers: the one
	// picked, else this one (new chat); a local chat's own computer.
	// A side chat takes Main's computer and its models, nothing else.
	const sidePicker =
		sideOnComputer && parentPlace
			? sideChatPicker({
					parent: parentPlace,
					computers,
					mainModelId: session.listedModelId || null,
				})
			: null;
	const targetId =
		sideOnComputer && parentPlace?.place === "device"
			? parentPlace.deviceId
			: ySquaredKind === "computer"
				? chatDeviceId
				: newChat
					? (placePick ?? here?.deviceId ?? projectComputer?.deviceId ?? null)
					: (chatDeviceId ?? (ranLocally ? (here?.deviceId ?? null) : null));
	// A computer's Super agent is listed there before its first message: it is
	// that computer's chat, not a new one (remote starts gate new chats only).
	const target = localChatsOff
		? undefined
		: choiceForChat(
				computers,
				targetId,
				newChat && ySquaredKind !== "computer",
			);
	targetIdRef.current = target?.id ?? null;
	const chatModelPlaces = composerModelPlaces({
		localReady: Boolean(target),
		listedModelId: session.listedModelId || null,
		newChat,
		chatPlace: placement.data?.place ?? null,
		ySquared: ySquaredKind,
	});
	const modelPlaces = sideOnComputer
		? { cloud: false, local: Boolean(target), chatIsLocal: true }
		: variant === "side"
			? { cloud: true, local: false, chatIsLocal: false }
			: chatModelPlaces;
	// The line when the parent's computer cannot take a send (offline, no models).
	const sideUnavailable = !sideOnComputer
		? null
		: localChatsOff
			? "Local chats are off for your account."
			: sidePicker?.place === "device"
				? sidePicker.unavailable
				: null;
	// Offered whatever harness the composer is on: picking one runs it on the
	// API harness (a new chat starts on Codex).
	const localModels = useMemo(
		() =>
			modelPlaces.local && target ? sessionModelsFromListed(target.models) : [],
		[modelPlaces.local, target],
	);
	const [localFolderPick, setLocalFolderPick] = useState<{
		deviceId: string;
		folder: string;
		/** The project selected when it was picked: another project ends the pick. */
		projectId: string | undefined;
	} | null>(null);
	// A folder project works in its own folder (kept on this computer), not the first one.
	const folderProject = selectedProject?.localFolderId ? selectedProject : null;
	const projectFolder =
		folderProject && target
			? projectComputer?.deviceId === target.id &&
				target.folders.some((folder) => folder.path === projectComputer.folder)
				? projectComputer.folder
				: folderForProject(
						readFolderProjects(),
						folderProject.id,
						target.folders.map((folder) => folder.path),
						folderProject.name,
					)
			: null;
	const localFolder = localFolderChoice({
		projectFolder,
		projectId: selectedProject?.id,
		deviceId: target?.id,
		allowed: target?.folders.map((folder) => folder.path) ?? [],
		pick: localFolderPick,
	});
	// A session chosen in the dialog (here or in the setup card) is imported
	// when it is chosen: it opens as the chat it became.
	function openImported(opened: OpenedSessionView) {
		onOpenImportedChat?.(opened.chatId);
	}
	const whereView = whereItRunsView({
		serverEnabled: computersQuery.data?.enabled,
		choices: computers,
		here,
	});
	const cloudModels = useMemo(() => {
		const listed = sessionModelsFromListed(
			composerListedModels({
				sessionModels: session.models,
				catalogModels: catalog.data ?? [],
				rememberedModels: listedCatalog,
				sessionConnected: connectedProviderId(session.connection) === harnessId,
				harnessId,
			}),
		);
		// Y² has no machine for the Claude CLI: no Claude subscription models.
		return withoutClaudeCode ? withoutClaudeCodeModels(listed) : listed;
	}, [
		withoutClaudeCode,
		session.models,
		session.connection,
		harnessId,
		listedCatalog,
		catalog.data,
	]);
	const localPickerModels = useMemo(
		() =>
			localModels.flatMap((model) => {
				const route = parseLocalRouteId(model.id);
				return route
					? [
							{
								id: model.id,
								// The section says where: the row needs the model only.
								label: model.label.split(" · ")[0] ?? model.label,
								provider: route.provider,
							},
						]
					: [];
			}),
		[localModels],
	);
	const models = useMemo(
		() => [
			...(modelPlaces.cloud ? cloudModels : []),
			...(harnessId === "api" ? localModels : []),
		],
		[modelPlaces.cloud, cloudModels, localModels, harnessId],
	);
	/** The models the composer may fall back to by itself: a new chat's own place only. */
	const placeModels = useMemo(
		() => modelsOfPlace(newChatPlace, models, localModels),
		[newChatPlace, models, localModels],
	);
	const [attachments, setAttachments] = useState<File[]>([]);
	/** The branch picked for a new chat, for the project it was picked in. */
	const [basePick, setBasePick] = useState<{
		projectId: string;
		branch: string;
	} | null>(null);
	const baseBranch =
		basePick && basePick.projectId === selectedProject?.id
			? basePick.branch
			: null;
	/** The machine size picked for a new chat; its first message carries it. */
	const [sizePick, setSizePick] = useState<MachineSizeId | null>(null);
	/** The size an open chat's machine is being given. */
	const [growingTo, setGrowingTo] = useState<MachineSizeId | null>(null);
	/**
	 * The last send that came back unsent. Sending the same message again reuses
	 * its id, so a send the server did accept is not queued twice.
	 */
	const unsentSend = useRef<{
		readonly id: string;
		readonly text: string;
		readonly files: readonly File[];
	} | null>(null);
	const [attachmentError, setAttachmentError] = useState<string | null>(null);
	/** The draft whose send waits for a folder; asked for only while there is none. */
	const [folderAskedFor, setFolderAskedFor] = useState<string | null>(null);
	/** The draft whose send was stopped: its model is not one of the place chosen for it. */
	const [wrongPlaceFor, setWrongPlaceFor] = useState<string | null>(null);
	/** Why a choice in "Where it runs" did not take effect (Cloud with no cloud model). */
	const [whereNotice, setWhereNotice] = useState<string | null>(null);
	function attachFiles(selected: readonly File[]) {
		// A chat on a computer the browser lists live takes text only: say so now, not when it fails.
		const textOnly = computerAttachmentRefusal({
			desktopApp: desktopBridge() !== null,
			toLiveComputer:
				computerChatDeviceId(session.agentSessionId) !== null ||
				(newChat && isLiveComputer(target?.id)),
		});
		if (textOnly) {
			setAttachmentError(textOnly);
			return;
		}
		const additions = selected.filter(
			(file) =>
				!attachments.some(
					(existing) =>
						existing.name === file.name &&
						existing.size === file.size &&
						existing.lastModified === file.lastModified,
				),
		);
		const pathOf = desktopBridge()?.local?.pathOfFile;
		const { files, paths } = attachOrName(
			attachments,
			additions,
			(runsHere && pathOf) || null,
		);
		if (paths.length)
			setDraft((current) =>
				[current.trimEnd(), ...paths, ""].join(" ").trimStart(),
			);
		setAttachments(files);
		setAttachmentError(attachmentLimitError(files, bigFilesElsewhere));
	}
	/** This message goes to an agent on this very computer: it can open files where they are. */
	const runsHere = Boolean(parseLocalRouteId(modelId) && target?.here);
	const bigFilesElsewhere =
		!runsHere && target?.here && desktopBridge()?.local?.pathOfFile
			? " Big files work in chats on this computer."
			: "";
	const readPastedText = useServerFn(readPastedTextFn);
	const pastedTextSession = session.agentSessionId;
	const loadPastedText = pastedTextSession
		? (attachmentId: string) =>
				readPastedText({
					data: { sessionId: pastedTextSession, attachmentId },
				})
		: undefined;
	// A message with only attachments still needs words for the transcript and model.
	const sendableDraft = (text: string) =>
		text || (attachments.length ? ATTACHMENTS_ONLY_TEXT : "");
	// A project that is only a folder on a computer: the server knows none of it.
	const onServer =
		Boolean(selectedProject?.id) && !isLocalProjectId(selectedProject?.id);
	const loadRecovery = useServerFn(getConversationRecoveryPoints);
	const recoverPoint = useServerFn(restoreConversationPoint);
	// Known on the server too, so the transcript keeps a recovery row under
	// each user message from the first paint while the points load.
	const recoverable =
		onServer &&
		!!session.agentSessionId &&
		(harnessId === "codex" || harnessId === "api");
	const recoveryPoints = useQuery({
		queryKey: chatSideKeys.recoveryPoints(
			selectedProject?.id,
			session.agentSessionId,
			session.items.length,
			session.turnStatus,
		),
		enabled: recoverable,
		// The key holds the chat's length and turn status; going back to a
		// chat within the window shows its points without reading them again.
		staleTime: 30_000,
		queryFn: () => {
			if (!selectedProject || !session.agentSessionId) return [];
			return loadRecovery({
				data: {
					projectId: selectedProject.id,
					sessionId: session.agentSessionId,
				},
			});
		},
	});
	const loadForkStatus = useServerFn(getConversationForkStatus);
	const retryFork = useServerFn(retryConversationForkFn);
	const [forkRetrying, setForkRetrying] = useState(false);
	// A forked chat opens before its VM copy is ready: a message sent meanwhile
	// waits queued. Only a chat without a VM can be one.
	const hubDelivery = useHubDelivery();
	const forkStatus = useQuery({
		queryKey: [
			"conversation-fork",
			selectedProject?.id,
			session.agentSessionId,
		],
		enabled: onServer && !!session.agentSessionId && !session.workspaceId,
		queryFn: () =>
			selectedProject && session.agentSessionId
				? loadForkStatus({
						data: {
							projectId: selectedProject.id,
							sessionId: session.agentSessionId,
						},
					})
				: null,
		// While the user's hub pushes, the copy's end is signalled instead.
		refetchInterval: (query) =>
			query.state.data?.state === "preparing"
				? pollUnlessPushed(hubDelivery, 2_000)
				: false,
	});
	useHubRead(
		[hubTopic.fork(session.agentSessionId ?? "")],
		() => void forkStatus.refetch({ cancelRefetch: false }),
		{
			enabled: onServer && !!session.agentSessionId && !session.workspaceId,
		},
	);
	const forkPreparing = forkStatus.data?.state === "preparing";
	const wasForkPreparing = useRef(false);
	useEffect(() => {
		// The copy is bound: Files and Changes now have a workspace to show.
		if (wasForkPreparing.current && !forkStatus.data)
			void refreshRecoveredWorkspace(queryClient);
		wasForkPreparing.current = forkPreparing;
	}, [forkPreparing, forkStatus.data, queryClient]);
	async function retryForkCopy() {
		if (!selectedProject || !session.agentSessionId) return;
		const key = [
			"conversation-fork",
			selectedProject.id,
			session.agentSessionId,
		];
		setForkRetrying(true);
		try {
			queryClient.setQueryData(
				key,
				await retryFork({
					data: {
						projectId: selectedProject.id,
						sessionId: session.agentSessionId,
					},
				}),
			);
		} catch (cause) {
			queryClient.setQueryData(key, {
				state: "failed",
				message:
					cause instanceof Error
						? cause.message
						: "Couldn't fork this chat. Try again.",
			});
		} finally {
			setForkRetrying(false);
		}
	}
	// Text typed before the page's scripts ran, or this browser's saved draft
	// that the first-paint script filled in, stays in the composer. It
	// hydrates as the server rendered it (no draft) and takes the text up
	// before the next paint, so what the draft drives (the send button)
	// updates too: hydration leaves server attributes as they are. A composer
	// mounted later reads its saved draft itself.
	const side = variant === "side";
	const inputId = side ? SIDE_COMPOSER_INPUT_ID : COMPOSER_INPUT_ID;
	const draftKey = side
		? `side:${session.agentSessionId ?? "new"}`
		: composerDraftKey(session.agentSessionId);
	const hydrating = useHydrating();
	const hydrated = useHydrated();
	const stopShortcutHint = useShortcutHint("stop");
	const typedBeforeHydration = useTypedBeforeHydration(inputId);
	const [draft, setDraft] = useState(
		() => initialDraft || (hydrating ? "" : loadComposerDraft(draftKey)),
	);
	useLayoutEffect(() => {
		if (typedBeforeHydration)
			setDraft((current) => current || typedBeforeHydration);
	}, [typedBeforeHydration]);
	const prefillAt = prefill?.at;
	/** When the request in `autoSend` came: state, so its readiness renders. */
	const [autoSendAt, setAutoSendAt] = useState<number | null>(null);
	/** A prefill to send by itself as soon as the new chat can take it. */
	const autoSend = useRef<{
		readonly text: string;
		readonly messageId?: string;
	} | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new request (its time), not each render.
	useEffect(() => {
		if (!prefill) return;
		if (prefill.send) {
			autoSend.current = {
				text: prefill.text,
				...(prefill.messageId ? { messageId: prefill.messageId } : {}),
			};
			setAutoSendAt(prefill.at);
			return;
		}
		const { text, append } = prefill;
		setDraft((current) => draftWithPrefill(current, text, append === true));
		requestAnimationFrame(() => textareaRef.current?.focus());
	}, [prefillAt]);
	// Saved as it is typed, under the chat it was typed in; cleared at once
	// when it empties (a send). Moving to another chat or unmounting saves
	// the pending text right away, still under its own chat.
	const draftSaver = useRef<DraftSaver | null>(null);
	draftSaver.current ??= createDraftSaver(
		saveComposerDraft,
		DRAFT_SAVE_DELAY_MS,
	);
	const savedDraft = useRef(draft);
	const draftKeyNow = useRef(draftKey);
	draftKeyNow.current = draftKey;
	useEffect(() => {
		if (draft === savedDraft.current) return;
		savedDraft.current = draft;
		draftSaver.current?.typed(draftKeyNow.current, draft);
	}, [draft]);
	const savedUnder = useRef(draftKey);
	useEffect(() => {
		// A new chat's box stays while its chat gets its id: its text moves along,
		// or the next new chat's box would show it too.
		const before = savedUnder.current;
		savedUnder.current = draftKey;
		if (before !== draftKey && !side) {
			saveComposerDraft(before, "");
			draftSaver.current?.typed(draftKey, savedDraft.current);
		}
		return () => draftSaver.current?.flush();
	}, [draftKey, side]);
	// A reload (onto a new deploy, new-build-reload.ts) or leaving the page
	// keeps text typed in the last moment before it.
	useEffect(() => {
		const flush = () => draftSaver.current?.flush();
		window.addEventListener("pagehide", flush);
		return () => window.removeEventListener("pagehide", flush);
	}, []);
	/** A send: this chat's saved draft goes now, before the chat can change. */
	const clearSavedDraft = () => {
		savedDraft.current = "";
		draftSaver.current?.typed(draftKey, "");
	};
	/** An unsent message, back in this box: before what was typed since. */
	const takeBack = useCallback((message: ReturnedMessage) => {
		// On the page before the next key: a letter typed first would put the box's
		// old text back over it, and the message was gone.
		if (message.text)
			flushSync(() =>
				setDraft((current) => draftWithReturned(current, message.text)),
			);
		if (message.files.length)
			setAttachments((current) => [...message.files, ...current]);
	}, []);
	const onPage = useRef(false);
	useEffect(() => {
		onPage.current = true;
		const leave = returnedMessages.show(draftKey, takeBack);
		return () => {
			onPage.current = false;
			leave();
		};
	}, [draftKey, takeBack]);
	const drafting = draft.trim().length > 0;
	const draftStarted = useRef(onDraftStarted);
	draftStarted.current = onDraftStarted;
	const loadProjectCommands = useServerFn(listProjectCommandsFn);
	const saveProjectSecret = useServerFn(saveProjectSecretFn);
	const pushApprovalStatus = useServerFn(pushApprovalStatusFn);
	const pushApprovedChange = useServerFn(pushApprovedChangeFn);
	const claimLocalPush = useServerFn(claimLocalPushFn);
	const settleLocalPush = useServerFn(settleLocalPushFn);
	/**
	 * A local chat's Push: the commit is on the computer the chat runs on,
	 * so this app pushes it with the user's git (claimLocalPush, then the
	 * desktop bridge, then the result to the server for the card and notice).
	 */
	async function pushLocally(sessionId: string, itemId: string) {
		const local = desktopBridge()?.local;
		const deviceId = localChats?.deviceId;
		if (!local?.pushApproved || !deviceId)
			throw new Error(
				"Push it from the desktop app on the computer this chat runs on.",
			);
		const claimed = await claimLocalPush({
			data: { sessionId, itemId, deviceId },
		});
		if ("state" in claimed) return claimed.state;
		const outcome = await local
			.pushApproved(claimed.push)
			.catch((error: unknown) => ({
				answer: "failed" as const,
				detail: desktopErrorMessage(error, "the push could not run"),
			}));
		return settleLocalPush({ data: { sessionId, itemId, ...outcome } });
	}
	const cancelPushApproval = useServerFn(cancelPushApprovalFn);
	const saveDefaultBranchPush = useServerFn(saveDefaultBranchPushFn);
	/**
	 * A push card of a chat only this computer holds: the app keeps the
	 * request and pushes with the user's git. A new answer is told to the
	 * agent as a message, so Deny and Approve both reach it.
	 */
	async function answerLocalOnlyPush(
		itemId: string,
		action: "status" | "push" | "always" | "cancel",
	): Promise<PushCardState> {
		const local = desktopBridge()?.local;
		const folder =
			localOnlyFolder ??
			(placement.data?.place === "device" ? placement.data.folder : null);
		const card = session.items.find(
			(item): item is PushApprovalItem =>
				item.id === itemId && item.kind === "pushApproval",
		);
		if (!local?.pushRequest || !folder || !card)
			throw new Error(PUSH_NOT_HELD_HERE);
		const state = await local.pushRequest({
			folder,
			chatId: session.agentSessionId ?? "",
			requestId: card.requestId,
			action,
		});
		if (action !== "status" && state.answer !== "pending")
			sendText(pushResultNotice(card, state));
		return state;
	}
	/**
	 * A card the app on this computer holds (its request is kept here) is
	 * answered here; any other (a cloud workspace's, or a chat the server
	 * records) goes to the server as before.
	 */
	async function pushHere(
		itemId: string,
		action: "status" | "push" | "always" | "cancel",
		server: () => Promise<PushCardState>,
	): Promise<PushCardState> {
		try {
			return await answerLocalOnlyPush(itemId, action);
		} catch (error) {
			const held = error instanceof Error ? error.message : "";
			if (
				held.includes(PUSH_NOT_HELD_HERE) ||
				held.includes(LOCAL_PUSH_UNAVAILABLE_TEXT)
			)
				return server();
			throw error;
		}
	}
	/** A server-backed chat on this computer: Approve and always allow also turns the project's and the folder's asking off. */
	async function pushLocallyAlways(sessionId: string, itemId: string) {
		const state = await pushLocally(sessionId, itemId);
		if (state.answer !== "pushed") return state;
		const folder =
			placement.data?.place === "device" ? placement.data.folder : null;
		await desktopBridge()
			?.local?.setDefaultPushGuard?.(folder ?? "", false)
			.catch(() => undefined);
		if (onServer && selectedProject)
			await saveDefaultBranchPush({
				data: { projectId: selectedProject.id, allowed: true },
			}).catch(() => undefined);
		return state;
	}
	const projectCommands = useQuery({
		queryKey: ["project-commands", selectedProject?.id, session.agentSessionId],
		// Only when the user starts a slash command; never wakes a paused VM.
		enabled: onServer && draft.startsWith("/"),
		staleTime: 60_000,
		queryFn: () =>
			selectedProject
				? loadProjectCommands({
						data: {
							projectId: selectedProject.id,
							sessionId: session.agentSessionId ?? undefined,
						},
					})
				: [],
	});
	// Typing copies the new chat's cloud machine ahead (billed while it runs):
	// not for a chat that runs on a computer, which never uses it.
	const runsOnComputer = Boolean(target && parseLocalRouteId(modelId));
	const runsOnComputerRef = useRef(runsOnComputer);
	runsOnComputerRef.current = runsOnComputer;
	useEffect(() => {
		if (drafting && !runsOnComputerRef.current) draftStarted.current?.();
	}, [drafting]);
	const [reasoningId, setReasoningId] = useState(agentChange?.reasoning ?? "");
	const [speed, setSpeed] = useState<ComposerSpeed>("");
	// A speed picked for a model that was only browsed: applied once it is chosen.
	const pendingSpeed = useRef<ComposerSpeed | null>(null);
	const [alternateContext, setAlternateContext] = useState(false);
	const [lastModelByHarness, setLastModelByHarness] = useState<
		Partial<Record<AgentProviderId, string>>
	>(() =>
		session.listedModelId ? { [harnessId]: session.listedModelId } : {},
	);
	// The model chosen last time in this browser; read after hydration. A new
	// chat opens on it (and its harness), not on the first model listed.
	const [rememberedChoice, setRememberedChoice] =
		useState<ComposerChoice | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: once, when the composer opens.
	useEffect(() => {
		const choice = readComposerChoice();
		setRememberedChoice(choice);
		// A chat whose read has not landed only looks empty: not a new chat.
		if (
			choice &&
			session.items.length === 0 &&
			!opening &&
			!ySquaredKind &&
			choice.harnessId !== harnessId
		)
			onHarnessIdChange(choice.harnessId);
	}, []);
	// A computer Y² runs ytimesy's own harness: its computer's models are
	// listed on it only.
	useEffect(() => {
		if (ySquaredKind === "computer" && harnessId !== "api")
			onHarnessIdChange("api");
	}, [ySquaredKind, harnessId, onHarnessIdChange]);
	const selectedModel = models.find((model) => model.id === modelId);
	const [optimisticItems, setOptimisticItems] = useState<SessionItem[]>([]);
	const [slashIndex, setSlashIndex] = useState(0);
	/** The user moved through the menu, so Enter takes the highlighted entry. */
	const [slashPicked, setSlashPicked] = useState(false);
	const [slashMenuDismissed, setSlashMenuDismissed] = useState<string | null>(
		null,
	);
	// Kept while the person types, so the transcript does not render again.
	const items = useMemo(
		() => visibleSessionItems(session.items, optimisticItems),
		[session.items, optimisticItems],
	);
	useMarkPlanLimitFromSwitches(items);
	useRecheckCodexCatalogOnUnavailable(items, harnessId);
	// The message held for setup shows in the setup block (with its own
	// Edit and Remove), not again as a queued message.
	const heldMessageId = setupHold?.messageId;
	const commitOnly = turnSavingChanges(items, session.turnStatus);
	const timelineItems = useMemo(() => {
		const unheld = heldMessageId
			? items.filter(
					(item) => !(item.id === heldMessageId && isQueuedUserMessage(item)),
				)
			: items;
		// Only the commit remains: a message sent meanwhile looks like any sent one.
		const shown = commitOnly ? queuedMessagesShownAsSent(unheld) : unheld;
		// An old stored welcome is drawn without the "turn me off" sentence.
		return shown.map((item) =>
			item.kind === "agentMessage" &&
			String(item.id).startsWith("welcome-") &&
			displayWelcome(item.text) !== item.text
				? { ...item, text: displayWelcome(item.text) }
				: item,
		);
	}, [items, heldMessageId, commitOnly]);
	// While only the commit remains the chat reads as settled everywhere
	// (composer, agents list, timeline); the server still holds the turn
	// until the commit ends, and a send meanwhile waits for it there.
	const turnStatus = displayTurnStatus(items, session.turnStatus);
	// The agent can move this chat to the cloud mid-turn (move_to_cloud): the
	// place read would stay 'This computer' for its 30 s staleness, so a
	// finished move_to_cloud call reads the place again at once.
	// Only a call that really moved the chat counts: a plan, a refusal or a
	// failure finishes too, and must not switch the composer to the cloud.
	const movesDone = items.filter(moveCallMovedTheChat).length;
	const movesSeen = useRef(movesDone);
	useEffect(() => {
		if (movesDone > movesSeen.current && session.agentSessionId) {
			const chatId = session.agentSessionId;
			// First what the page keeps of the computer's list (read before the
			// move, it still names the chat as one that runs here), then every read
			// that depends on it: the place, the sidebar's rows.
			void noteChatMovedToCloud(chatId).finally(() => {
				void queryClient.invalidateQueries({
					queryKey: chatPlacementKey(chatId),
				});
				// The chat is now one of the server's, in its repository's project:
				// the lists that hold its row are read again with it.
				for (const queryKey of [
					[COMPUTER_LIST_KEY],
					["projects"],
					["agent-sessions"],
				])
					void queryClient.invalidateQueries({ queryKey });
				window.dispatchEvent(new Event(LOCAL_ENTRIES_CHANGED));
			});
		}
		movesSeen.current = movesDone;
	}, [movesDone, session.agentSessionId, queryClient]);

	// Goal mode (the model started it): the composer says so while it runs.
	const goal = activeGoal(items, turnStatus);
	// The turn answered and only commits its changes: Send, not Stop
	// (turnStatus already reads as settled then).
	const stoppable = turnStatus === "running";
	// No reload onto a new deploy mid-send or while this chat's turn streams.
	useHoldNewBuildReload("send", busy);
	useHoldNewBuildReload("turn", turnStatus === "running");
	// Quiet failures (docs/quiet-failures.md): the composer's model against the
	// one the chat holds; only whether they differ leaves the page, never an id.
	useEffect(() => {
		const chatId = session.agentSessionId;
		if (!chatId || variant === "side") return;
		noteModelLook({
			chatId,
			mismatched: modelMismatch({
				shown: modelId,
				held: ownModelId,
				pickedInPage: chatModelChoice(chatId, harnessId),
				busy: busy || turnStatus === "running" || opening,
			}),
		});
		return () => noteModelLook(null);
	}, [
		session.agentSessionId,
		variant,
		modelId,
		ownModelId,
		harnessId,
		busy,
		turnStatus,
		opening,
	]);
	/** The agents list: the lead, then this request's helpers; one is open in the chat view. */
	const agents = agentPanelRows({
		tasks: childTasks,
		leadItems: items,
		leadTurnStatus: turnStatus,
		leadHarness: harnessId,
		leadModelId: session.listedModelId,
		background: backgroundRuns?.filter((run) => !run.wake),
	});
	const identities = useMemo(() => helperIdentities(childTasks), [childTasks]);
	// Helpers of a chat on this computer: the app stops them (no server holds them).
	// So does it a command Claude Code left running (a dev server).
	const localHelperIds = useMemo(
		() =>
			new Set([
				...childTasks.filter((task) => task.local).map((task) => task.id),
				...(backgroundRuns ?? [])
					.filter((run) => isClaudeCommandId(run.id))
					.map((run) => `background:${run.id}`),
			]),
		[childTasks, backgroundRuns],
	);
	// Main waits while its cloud helpers work: Stop reaches them (the server
	// stops a chat's helpers with it). A helper here has its own Stop.
	const stopsHelpers =
		!stoppable &&
		agents.helpers.some(
			(row) => row.status === "working" && !localHelperIds.has(row.id),
		);
	const stopLocalHelper = (id: string) => {
		const chatId = session.agentSessionId;
		if (id.startsWith("background:")) {
			if (chatId)
				void stopCommandOnComputer(chatId, id.slice("background:".length))
					.then(() => onCommandStopped?.())
					.catch(() => toast.error("Couldn't stop it. Try again."));
			return;
		}
		void desktopBridge()
			?.chats?.stop?.({ chatId: id })
			.then(() => queryClient.invalidateQueries({ queryKey: ["agent-tasks"] }));
	};
	const [selectedAgentId, setSelectedAgentId] = useState(LEAD_ROW_ID);
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	// A fresh thread is ready to type in, and so is the thread the page opens
	// with (its draft script focused the box; a streamed copy replaces that box).
	// On a phone the keyboard waits for a tap.
	// biome-ignore lint/correctness/useExhaustiveDependencies: once per opened chat.
	useEffect(() => {
		const opening = !side && pageOpening;
		if (!side) pageOpening = false;
		if (session.agentSessionId) {
			const focused = document.activeElement;
			if (!opening || (focused && focused !== document.body)) return;
		}
		if (!window.matchMedia("(pointer: fine)").matches) return;
		textareaRef.current?.focus({ preventScroll: true });
	}, [session.agentSessionId, selectedProject?.id]);
	/** The composer's caret, for the "@" popover. */
	const [caret, setCaret] = useState(0);
	const dictation = useDictation({
		draft,
		setDraft,
		textareaRef,
		projectNames: selectedProject ? [selectedProject.name] : [],
	});
	const [mentionIndex, setMentionIndex] = useState(0);
	const [mentionDismissed, setMentionDismissed] = useState<string | null>(null);
	const selectedHelper = agents.helpers.find(
		(row) => row.id === selectedAgentId,
	);
	const selectedTask = selectedHelper
		? childTasks.find((task) => task.id === selectedHelper.id)
		: undefined;
	// The suggested next message: what this chat would show in an empty box,
	// until the person types or takes it.
	const suggestionsSetting = useSuggestionsOn();
	const localSuggestion = useLocalSuggestion(session.agentSessionId);
	const [dismissedSuggestion, setDismissedSuggestion] = useState("");
	const offeredSuggestion =
		suggestionsSetting === false || selectedHelper
			? null
			: shownNextSuggestion({
					chatId: session.agentSessionId,
					turnStatus: session.turnStatus,
					items,
					draft: "",
					attachments: attachments.length,
					local: localSuggestion,
				});
	const suggestionKey = `${session.agentSessionId}:${offeredSuggestion}`;
	const suggestion =
		draft || dismissedSuggestion === suggestionKey ? null : offeredSuggestion;
	// The agent whose composer this is never appears: it is the one written to.
	const mentionSelf = selectedHelper?.id ?? MAIN_MENTION_ID;
	// A helper's composer reaches no other thread: only the lead's offers them.
	const mentionSelfThread = selectedHelper ? undefined : session.agentSessionId;
	const mentionList = useMemo(
		() => [
			...mentionAgents(identities, mentionSelf),
			...(selectedHelper
				? []
				: threadMentionAgents(mentionThreads, mentionSelfThread)),
		],
		[
			identities,
			mentionSelf,
			selectedHelper,
			mentionThreads,
			mentionSelfThread,
		],
	);
	const sendToHelper = useServerFn(sendHelperMessage);
	/** Messages the user sent a helper that its list does not show yet. */
	const [helperOutbox, setHelperOutbox] = useState<
		readonly {
			readonly id: string;
			readonly helperId: string;
			readonly text: string;
			readonly sentAt: number;
		}[]
	>([]);
	const [helperError, setHelperError] = useState<string | null>(null);
	const [noProject, setNoProject] = useState<string | null>(null);
	/** The block a send attempt ran into; shown while that block still holds. */
	const [triedBlock, setTriedBlock] = useState<
		ComposerSendBlock["kind"] | null
	>(null);
	useEffect(() => {
		setHelperOutbox((current) => {
			const next = current.filter((sent) => {
				const task = childTasks.find((entry) => entry.id === sent.helperId);
				if (!task || Date.now() - sent.sentAt > 30_000) return false;
				const listed =
					task.queuedSteering?.some(
						(message) => message.from === "user" && message.text === sent.text,
					) ||
					task.items.some(
						(item) =>
							item.kind === "userMessage" &&
							parseSteering(item.text)?.text === sent.text,
					);
				return !listed;
			});
			return next.length === current.length ? current : next;
		});
	}, [childTasks]);
	function openAgent(id: string) {
		setHelperError(null);
		setSelectedAgentId((current) =>
			current === id && id !== LEAD_ROW_ID ? LEAD_ROW_ID : id,
		);
	}
	function sendDraftToHelper() {
		const text = draft.trim();
		if (!selectedHelper || !text || !selectedProject || !session.agentSessionId)
			return;
		if (!selectedHelper.messageable) {
			setHelperError(`${selectedHelper.name} has finished.`);
			return;
		}
		const id = crypto.randomUUID();
		const helperId = selectedHelper.id;
		setHelperError(null);
		setDraft("");
		setHelperOutbox((current) => [
			...current,
			{ id, helperId, text, sentAt: Date.now() },
		]);
		sendToHelper({
			data: {
				projectId: selectedProject.id,
				rootSessionId: session.agentSessionId,
				helperId,
				requestId: id,
				message: text,
			},
		}).then(
			() => queryClient.invalidateQueries({ queryKey: ["agent-tasks"] }),
			(cause: unknown) => {
				setHelperOutbox((current) => current.filter((sent) => sent.id !== id));
				setDraft((current) => (current.trim() ? current : text));
				setHelperError(
					cause instanceof Error
						? cause.message
						: "Could not send the message.",
				);
			},
		);
	}
	const parentName = (parentId: string) =>
		parentId === session.agentSessionId
			? MAIN_NAME
			: (identities.get(parentId)?.name ?? MAIN_NAME);
	// The same function while typing, so the transcript's rows are not drawn again.
	const afterRecovery = useStableCallback(onRecovered);
	const sessionId = session.agentSessionId;
	// biome-ignore lint/correctness/useExhaustiveDependencies: rebuilt when what the controls show changes.
	const recoveryControls = useMemo(
		() =>
			afterRecovery && recoverable && selectedProject && sessionId
				? (messageId: string) => {
						const point = recoveryPoints.data?.find(
							(point) => point.messageId === messageId,
						);
						// The row's room stays while the points load or when a
						// message has none: the transcript's spacing never moves.
						if (!point) return <ConversationRecoverySlot />;
						return (
							<ConversationRecovery
								codeAvailable={point.codeAvailable}
								forkAvailable={point.forkAvailable}
								busy={busy || session.turnStatus === "running"}
								onRecover={async (mode) => {
									const recovered = await recoverPoint({
										data: {
											projectId: selectedProject.id,
											sessionId,
											messageId,
											mode,
										},
									});
									// The server is done: the prompt and the restored
									// code show now, not after the chat reloads.
									if (recovered.prompt) setDraft(recovered.prompt);
									if (mode === "code" || mode === "both")
										void refreshRecoveredWorkspace(queryClient);
									await afterRecovery(
										recovered.id,
										recovered.prompt,
										recovered.items,
									);
									await recoveryPoints.refetch();
								}}
							/>
						);
					}
				: undefined,
		[
			afterRecovery,
			recoverable,
			selectedProject,
			sessionId,
			recoveryPoints.data,
			busy,
			session.turnStatus,
		],
	);
	const helperLines = { identities, onSelect: openAgent };
	const lastUserText = lastUserMessageText(items);
	const followUpLayout =
		side ||
		opening ||
		Boolean(setupHold) ||
		sessionUsesFollowUpLayout({
			items,
			turnStatus,
			listedTitle,
		});
	// A draft that continues a session looks like that chat already: its thread above the composer.
	// The runtime's live model list; null while it is unknown.
	const cloudModelIds =
		catalog.data && !catalog.isError
			? catalog.data.map((model) => model.id)
			: connectedProviderId(session.connection) === harnessId
				? session.models.map((model) => model.id)
				: null;
	const localModelChosen = localModels.some((model) => model.id === modelId);
	/** The new chat is on the target computer, also while that has no model chosen for it. */
	const placedOnTarget =
		Boolean(target) && (localModelChosen || newChatPlace?.kind === "computer");
	const onComputer =
		(!followUpLayout && placedOnTarget) ||
		// An open chat that runs on this or another computer has no cloud
		// environment to set up: its project's setup card does not apply.
		(followUpLayout &&
			(ranLocally || placement.data?.place === "device" || sideOnComputer));
	/** A computer's chats, a Super agent's and a side chat's have no machine of their own. */
	const machineShown =
		machine !== undefined &&
		selectedProject !== undefined &&
		!side &&
		!branchless &&
		!onComputer;
	// What the thread has is the server's to say, once it says it.
	const machineSizeShown =
		growingTo ??
		(followUpLayout
			? (machine?.size ?? sizePick)
			: (sizePick ?? machine?.size)) ??
		selectedProject?.machineSize ??
		DEFAULT_MACHINE_SIZE;
	const goesWhereChosen =
		followUpLayout ||
		ySquaredKind !== null ||
		newChatGoesWhereChosen({
			place: newChatPlace,
			modelId,
			computer: target ? { id: target.id, models: localModels } : null,
		});
	// The server made no new chat (its limit): said on "This computer" too, where
	// a sign-in card has no place. Not when the message goes to a chat only this
	// computer holds: the server's refusal does not stop that one.
	const newChatRefusedBy =
		localModelChosen &&
		!session.agentSessionId &&
		!followUpLayout &&
		session.connection.status === "failed" &&
		!connectionFailureIsSignIn(session.connection.message) &&
		!newChatFolderProject({
			localOnly: localOnlyActive(),
			here: target?.here === true,
			place: localFolder ? { folder: localFolder } : null,
		})
			? session.connection.provider
			: null;
	// On a computer the picker lists only that computer's models; in the cloud, only the cloud's.
	const localOnlyPicker =
		Boolean(target) &&
		localModels.length > 0 &&
		(sideOnComputer ||
			ySquaredKind === "computer" ||
			localModelChosen ||
			(!newChat && modelPlaces.chatIsLocal));
	// The sidebar's row shows this chat's selected model and, before its first
	// message, where it will run.
	const shownPlace = placedOnTarget ? "device" : "cloud";
	const openPlace = placement.data?.place;
	useEffect(() => {
		const chatId = session.agentSessionId;
		if (side || ySquaredKind || opening || !chatId || !modelId) return;
		return showChatModel(
			chatId,
			followUpLayout
				? {
						modelId,
						unsent: false,
						...(openPlace ? { place: openPlace } : {}),
					}
				: { modelId, unsent: true, place: shownPlace },
		);
	}, [
		side,
		ySquaredKind,
		opening,
		session.agentSessionId,
		modelId,
		followUpLayout,
		shownPlace,
		openPlace,
	]);
	// Set once the person picks a place; the desktop default then stays out.
	const explicitWhere = useRef(false);
	// Opening or sending in a chat ends that draft: the next new chat starts from the default again.
	useEffect(() => {
		if (!newChat) explicitWhere.current = false;
	}, [newChat]);
	/**
	 * "Where it runs": Cloud, or a computer and one of its models. `automatic`:
	 * the page's own default, not the person's choice (not kept as the chat's).
	 */
	function chooseWhere(where: string, automatic = false) {
		setAttachmentError(null);
		setWhereNotice(null);
		// An explicit pick, either way, ends the desktop default for this draft.
		explicitWhere.current = true;
		if (where === WHERE_CLOUD) {
			// Never a computer's model: with no cloud model listed, the last used
			// one is this computer's, and choosing it left the chat where it was.
			const cloud = modelAfterMoveToCloud(
				cloudModels,
				lastModelByHarness[harnessId],
				(listed) => preferredSessionModelId(listed),
			);
			// Cloud cannot run without a cloud model: say so and stay where the
			// chat visibly is, instead of falling back to this computer silently.
			const blocked = cloudChoiceBlock(cloud);
			if (blocked) {
				setWhereNotice(blocked);
				return;
			}
			setPlacePick(null);
			chooseModel(cloud);
			if (cloud) writeComposerChoice({ harnessId, modelId: cloud });
			return;
		}
		const computer = computers.find((choice) => choice.id === where);
		if (!computer || computer.disabled) return;
		setPlacePick(computer.id);
		targetIdRef.current = computer.id;
		setNewChatPlace({ kind: "computer", deviceId: computer.id });
		// A local chat runs ytimesy's own harness.
		if (harnessId !== "api") onHarnessIdChange("api");
		const keep = computer.models.some((model) => model.id === modelId);
		const next = keep ? modelId : (computer.models[0]?.id ?? "");
		if (automatic) setModelId(next);
		else chooseModel(next, "api");
		if (next) writeComposerChoice({ harnessId: "api", modelId: next });
	}
	// A folder project starts on this computer: it has no cloud to run in.
	const folderProjectId = folderProject?.id;
	const computerReady = Boolean(target?.models.length);
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when the project or the computer changes, not on every render.
	useEffect(() => {
		// A chat whose read has not landed only looks new.
		if (!folderProjectId || !newChat || opening || !target || !computerReady)
			return;
		if (!localModelChosen) chooseWhere(target.id, true);
	}, [
		folderProjectId,
		newChat,
		opening,
		target?.id,
		computerReady,
		localModelChosen,
	]);
	// The desktop app opens a new chat on this computer when it has a model.
	const defaultLocalModelId = defaultLocalModel({
		desktop: desktopBridge() !== null,
		computerSuperAgent: ySquaredKind === "computer",
		computerProject:
			Boolean(projectComputer) && target?.id === projectComputer?.deviceId,
		// A new chat, or a chat that runs on this computer (a computer's Super
		// agent included) with no model of this computer chosen yet: it opens on a ready model
		// instead of asking the person to set one up.
		// A cloud project's Super agent runs in the cloud: no default here.
		// A chat whose read has not landed only looks new.
		newChat:
			ySquaredKind !== "cloud" &&
			!opening &&
			(newChat ||
				(!localModelChosen &&
					(ySquaredKind === "computer" || modelPlaces.chatIsLocal))),
		explicitCloud: explicitWhere.current,
		localModelChosen,
		target: target ?? null,
		rememberedModelId: rememberedChoice?.modelId ?? null,
		// The chat's model as its view names it, even before its messages land.
		keepModelId:
			ownModelId ||
			session.listedModelId ||
			(session.items.length > 0 ? modelId : null),
	});
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when the default appears, not on every render.
	useEffect(() => {
		if (!defaultLocalModelId || !target) return;
		setPlacePick(target.id);
		setNewChatPlace({ kind: "computer", deviceId: target.id });
		if (harnessId !== "api") onHarnessIdChange("api");
		setModelId(defaultLocalModelId);
	}, [defaultLocalModelId, target?.id]);
	const availableModelIds = localModelChosen
		? localModels.map((model) => model.id)
		: cloudModelIds;
	// A folder project has no cloud: a chat in it runs on this computer. A chat
	// just opened says so only once its model and its place are read.
	const needsComputer = folderProjectNeedsComputer({
		folderProject: Boolean(folderProject),
		chatMoved: openChatMoved,
		onComputer: Boolean(parseLocalRouteId(modelId) && target),
	});
	const signInHere = folderNeedsSignInHere({
		needsComputer,
		here,
		projectDeviceId: projectComputer?.deviceId ?? null,
	});
	const sendBlock = signInHere
		? NO_MODEL_BLOCK
		: composerSendBlock({
				harnessId,
				blockers: session.sendBlockers,
				modelId,
				availableModelIds,
			});
	// On the desktop app with no model working on this computer and none in
	// the cloud, the card is there before anything is typed.
	const noModelYet =
		Boolean(here?.paired) &&
		localModels.length === 0 &&
		Boolean(sendBlock) &&
		(sendBlock?.kind === "no_model" ||
			sendBlock?.kind === "model_unavailable") &&
		(cloudModelIds?.length === 0 || session.sendBlockers?.includes("no_model"));
	// A message kept from before a reload (GitHub, a plan) still says what it needs.
	/** "Use the cloud instead" with no cloud model yet: the card shows the cloud's ways in. */
	const [cloudSetup, setCloudSetup] = useState(false);
	const [waitingText, setWaitingText] = useState<string | null>(null);
	const emptyNewChat = newChat && !side && !ySquaredKind;
	useEffect(() => {
		const waiting = readWaitingMessage(window.sessionStorage, Date.now());
		if (!emptyNewChat || !waiting) return;
		setWaitingText(waiting.text);
		// Still no project: that is what it waits for.
		if (greeting)
			setNoProject(
				composerProjectNotice({ desktop: desktopBridge() !== null }),
			);
		// It was typed under a chat the page may not open again: back in the box.
		setDraft((current) => current || waiting.text);
	}, [emptyNewChat, greeting]);
	const shownSendBlock =
		sendBlock &&
		(sendBlock.kind === triedBlock ||
			noModelYet ||
			signInHere ||
			// A project comes first: a plan alone would not send it.
			(selectedProject && waitingText === draft.trim()))
			? sendBlock
			: null;
	// An Enter refused only because one read of the computers lacked the model
	// goes when the next read has it, once (domain/held-enter.ts).
	const heldEnter = useRef<HeldEnter | null>(null);
	const sendTextLatest = useRef(sendText);
	sendTextLatest.current = sendText;
	const sendBlocked = sendBlock !== null;
	useEffect(() => {
		const held = heldEnter.current;
		if (!held) return;
		const step = heldEnterStep(held, {
			text: draft,
			modelId,
			box: draftKey,
			at: Date.now(),
			blocked: sendBlocked,
		});
		if (step === "wait") return;
		heldEnter.current = null;
		if (step === "send") sendTextLatest.current(held.text.trim());
	}, [draft, modelId, draftKey, sendBlocked]);
	// The person's own key was refused: the failure's row offers a new key, or a
	// plan. Going on with a plan changes the composer's model first (the next
	// messages run on it too), then sends once the composer holds it.
	const rejectedKey = useRejectedKey({
		items: session.items,
		chatModelId: modelPlaces.chatIsLocal ? null : session.listedModelId,
		codexModels: codexCatalog.models,
		lastUsed: [lastModelByHarness.api, lastModelByHarness.codex],
		noMachine: branchless,
	});
	const [continueOn, setContinueOn] = useState<
		(PlanModel & { chat: string | null; at: number }) | null
	>(null);
	useEffect(() => {
		if (!continueOn) return;
		const step = continueOnStep(continueOn, {
			chat: session.agentSessionId,
			harnessId,
			modelId,
			blocked: sendBlocked,
			at: Date.now(),
		});
		if (step === "wait") {
			// Never held for good: the buttons come back, and the composer says what blocks it.
			const timer = setTimeout(() => setContinueOn(null), CONTINUE_WAIT_MS);
			return () => clearTimeout(timer);
		}
		setContinueOn(null);
		if (step === "send") sendTextLatest.current(CONTINUE_TEXT);
	}, [continueOn, session.agentSessionId, harnessId, modelId, sendBlocked]);
	function continueOnPlan(next: PlanModel) {
		pickHarness.current = next.harnessId;
		if (harnessId !== next.harnessId) onHarnessIdChange(next.harnessId);
		chooseModel(next.modelId, next.harnessId);
		writeComposerChoice({ harnessId: next.harnessId, modelId: next.modelId });
		setContinueOn({ ...next, chat: session.agentSessionId, at: Date.now() });
	}
	function openSendBlockFix(block: ComposerSendBlock) {
		if (block.action === "model_picker")
			document.getElementById(MODEL_PICKER_ID)?.click();
		else onOpenSettings?.(block.action);
	}
	function composerCanSend(text: string, slashCommand: boolean) {
		if (sendBlock) return false;
		return composerSendIsEnabled({
			harnessId,
			connection: session.connection,
			turnStatus,
			snapshotAvailable: session.snapshotAvailable,
			canSend: session.canSend,
			busy,
			draft: text,
			modelId,
			slashDraft: slashCommand,
		});
	}
	const slashDraft = parseSlashDraft(draft);
	const claudeRoute = isClaudeCodeRoute(modelId);
	// A runner that reports Claude's compacting point also takes /compact; an
	// older desktop version would wait on it for ever.
	const claudeAgent = runsClaudeCode(modelId);
	const claudeCompacts =
		claudeAgent &&
		// The reading is Claude's own, not that of a model used before it.
		runsClaudeCode(session.listedModelId) &&
		(session.usage?.context ?? recordedContextUsage(session.items)?.context)
			?.compactAtTokens !== undefined;
	const slashCommands = useMemo(
		() =>
			composerSlashCommands({
				authenticated: harnessReady,
				requiresAccountLogin: harnessRequiresAccountLogin(harnessId),
				turnRunning: turnStatus === "running",
				canSend: composerReady,
				hasLastUserMessage: Boolean(lastUserText),
				hasModels: models.length > 0,
				canCompact:
					// A chat on a computer needs no cloud connection.
					(composerReady || localModelChosen) &&
					Boolean(lastUserText) &&
					(!claudeAgent || claudeCompacts),
				compactUnavailableReason:
					claudeAgent && !claudeCompacts
						? "Claude Agent manages its own context"
						: undefined,
			}),
		[
			composerReady,
			harnessId,
			lastUserText,
			localModelChosen,
			claudeAgent,
			claudeCompacts,
			models.length,
			harnessReady,
			turnStatus,
		],
	);
	// Mods' slash commands: a name the app already uses stays the app's.
	const takenTriggers = useMemo(
		() => new Set(slashCommands.map((command) => command.trigger.slice(1))),
		[slashCommands],
	);
	const modCommands = useModSlots(takenTriggers).commands;
	// The side chat sits in the right sidebar, whose tabs these commands open.
	const allSlashCommands = side
		? []
		: [
				...slashCommands,
				...modCommands.map(({ mod, slot }) => ({
					id: "mod" as const,
					trigger: `/${slot.name}`,
					label: slot.title,
					description: mod.manifest.name,
					availability: "ready" as const,
					modFolder: mod.folder,
				})),
				...(projectCommands.data ?? []).map((command) => ({
					...command,
					availability: composerReady
						? command.availability
						: ("unavailable" as const),
					unavailableReason: "Wait for the current run to finish",
				})),
			];
	// Only an exact command runs; any other slash text is an ordinary message.
	const draftCommand = slashDraft
		? exactSlashCommand(slashDraft, allSlashCommands)
		: null;
	const visibleSlashCommands =
		slashDraft && slashMenuDismissed !== draft
			? slashMenuCommands(slashDraft, allSlashCommands)
			: [];

	// "@": the chat's other agents, filtered by what follows it.
	const handleDictationKey = (
		event: React.KeyboardEvent<HTMLTextAreaElement>,
	) => {
		if (event.key !== "Escape" || dictation.state.kind === "off") return false;
		event.preventDefault();
		dictation.cancel();
		return true;
	};
	const mention =
		mentionDismissed !== draft ? activeMention(draft, caret) : null;
	const visibleMentions = mention
		? mentionMatches(mentionList, mention.query)
		: [];

	// biome-ignore lint/correctness/useExhaustiveDependencies: Every edit of the draft resets the menu highlight.
	useEffect(() => {
		setSlashIndex(0);
		setSlashPicked(false);
		setMentionIndex(0);
	}, [draft]);

	function pickMention(agent: MentionAgent) {
		if (!mention) return;
		const next = insertMention(draft, mention, caret, agent.name);
		setDraft(next.text);
		setCaret(next.caret);
		requestAnimationFrame(() => {
			const input = textareaRef.current;
			input?.focus();
			input?.setSelectionRange(next.caret, next.caret);
		});
	}

	function handleMentionKey(event: KeyboardEvent<HTMLTextAreaElement>) {
		if (visibleMentions.length === 0) return false;
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			const step = event.key === "ArrowDown" ? 1 : -1;
			setMentionIndex(
				(index) =>
					(index + step + visibleMentions.length) % visibleMentions.length,
			);
			return true;
		}
		if (event.key === "Escape") {
			event.preventDefault();
			setMentionDismissed(draft);
			return true;
		}
		if (event.key === "Enter" || event.key === "Tab") {
			const agent = visibleMentions[mentionIndex];
			if (!agent || event.nativeEvent.isComposing) return false;
			event.preventDefault();
			pickMention(agent);
			return true;
		}
		return false;
	}

	const catalogSettled =
		connectedProviderId(session.connection) === harnessId ||
		(catalog.isFetched && !catalog.isPlaceholderData);
	// A new chat starts on the ChatGPT account. Without one it goes on ytimesy's
	// own agent, which runs every other plan and key and says when there is none.
	const noChatgptAccount =
		newChat &&
		!side &&
		!ySquaredKind &&
		!opening &&
		harnessId === "codex" &&
		connectedProviderId(session.connection) !== "codex" &&
		catalog.isFetched &&
		!catalog.isPlaceholderData &&
		catalog.data?.length === 0;
	useEffect(() => {
		if (noChatgptAccount) onHarnessIdChange("api");
	}, [noChatgptAccount, onHarnessIdChange]);
	/** The chat the composer's model was set for: another chat's never carries over. */
	const modelChat = useRef(session.agentSessionId ?? null);
	// The agent changed its own model: this chat's choice, before the rule below reads it.
	const agentChangedAt = agentChange?.at;
	// biome-ignore lint/correctness/useExhaustiveDependencies: once per change; its time names it.
	useEffect(() => {
		if (!agentChange || !session.agentSessionId) return;
		noteFollowedModelChange(session.agentSessionId, agentChange);
		const harness = composerHarnessOf(agentChange);
		if (harness !== harnessId) onHarnessIdChange(harness);
	}, [agentChangedAt, session.agentSessionId]);
	// One rule decides the composer's model (chat-composer-model.ts): this chat's
	// choice in this page, else its own model, else what the composer holds.
	// A pick from another harness's section switches the harness first; until
	// that harness's own catalog arrives the list is a stand-in that may not
	// hold the pick, so a choice is kept, not replaced.
	// biome-ignore lint/correctness/useExhaustiveDependencies: the agent's change is noted as the chat's choice just above.
	useEffect(() => {
		const chatId = session.agentSessionId ?? null;
		// Opening another chat (not a new chat's draft getting its id): what the
		// composer held was that chat's.
		const carried = modelChat.current !== null && modelChat.current !== chatId;
		// A new chat's draft got its id (a chat started from the sidebar is picked
		// and sent before it has one): the draft's choice is that chat's, over
		// anything recorded for the id while it was being made.
		const draftHeld = draftChoice.current;
		if (
			draftHeld &&
			draftBecomesChat({
				previousChatId: modelChat.current,
				chatId,
				hasDraftChoice: true,
				draftSent: draftHeld.sent,
				chatEmpty: session.items.length === 0,
				opening,
			})
		)
			noteChatModelChoice(chatId, draftHeld.harnessId, draftHeld.modelId);
		// A new draft starts with no choice of its own; a draft's choice ends with it.
		if (chatId !== modelChat.current) draftChoice.current = null;
		modelChat.current = chatId;
		const connectedHarness = connectedProviderId(session.connection);
		const lastUsedForCatalog = composerFallbackModel({
			lastUsedHere: lastModelByHarness[harnessId] ?? "",
			chatModelId:
				connectedHarness === harnessId ? (session.listedModelId ?? "") : "",
			// Read here too: the state is set by an effect of the same first commit.
			remembered: ySquaredKind
				? ""
				: ((rememberedChoice ?? readComposerChoice())?.modelId ?? ""),
			openedFromAnotherChat: carried,
		});
		const draft = draftChoice.current;
		const choice = chatId
			? chatModelChoice(chatId, harnessId, session.listedModelAt)
			: draft?.harnessId === harnessId
				? draft.modelId
				: "";
		setModelId((held) => {
			const current = carried ? "" : held;
			const wanted = choice || ownModelId || current;
			// A computer Y² keeps its own model while its computer's models load.
			// So does a new chat put on a computer: never the cloud's meanwhile.
			if (
				(ySquaredKind === "computer" || newChatPlace?.kind === "computer") &&
				placeModels.length === 0 &&
				wanted
			)
				return wanted;
			return composerModelForChat({
				current,
				choice,
				chatModelId: ownModelId,
				catalog: placeModels,
				catalogSettled: catalogSettled || newChatPlace?.kind === "computer",
				lastUsedForCatalog,
				excludedIds: session.blockedListedModelIds,
				movedToCloud,
			});
		});
	}, [
		movedToCloud,
		ySquaredKind,
		catalogSettled,
		harnessId,
		lastModelByHarness,
		rememberedChoice,
		ownModelId,
		agentChangedAt,
		opening,
		session.agentSessionId,
		session.items.length,
		session.blockedListedModelIds,
		session.connection,
		session.listedModelId,
		session.listedModelAt,
		newChatPlace,
		placeModels,
	]);

	// A chat the person had open on a computer moved to the cloud: said once, and
	// its cloud model is this chat's choice from then on. It follows the chat's
	// place, not the move's own call: the page can read the server's copy, which
	// has no end of that call, before it ever sees the call end.
	const seenOnComputer = useRef<string | null>(null);
	const openedPlace = placement.data?.place;
	useEffect(() => {
		if (openedPlace === "device")
			seenOnComputer.current = session.agentSessionId;
	}, [openedPlace, session.agentSessionId]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when the move is known and the cloud's models are, once per move.
	useEffect(() => {
		const chatId = session.agentSessionId;
		if (!movedToCloud || !catalogSettled) return;
		if (!chatId || seenOnComputer.current !== chatId) return;
		seenOnComputer.current = null;
		const picked = chatModelChoice(chatId, harnessId);
		// A cloud model the person picked meanwhile stays.
		const cloud =
			picked && !parseLocalRouteId(picked)
				? picked
				: modelAfterMoveToCloud(
						cloudModels,
						lastModelByHarness[harnessId],
						(listed) => preferredSessionModelId(listed),
					);
		if (cloud !== picked) chooseModel(cloud, harnessId);
		if (cloud) writeComposerChoice({ harnessId, modelId: cloud });
		toast(movedToCloudToast(cloud !== ""));
	}, [movedToCloud, catalogSettled, session.agentSessionId]);

	useEffect(() => {
		if (!modelId || !models.some((model) => model.id === modelId)) return;
		setLastModelByHarness((current) =>
			current[harnessId] === modelId
				? current
				: { ...current, [harnessId]: modelId },
		);
	}, [harnessId, modelId, models]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: Model changes must reset overrides even when their default reasoning levels match.
	useEffect(() => {
		setReasoningId(selectedModel?.reasoning?.defaultLevelId ?? "");
		setSpeed(pendingSpeed.current ?? "");
		pendingSpeed.current = null;
		setAlternateContext(false);
	}, [selectedModel?.id, selectedModel?.reasoning?.defaultLevelId]);
	// After the reset above: the level the agent chose with its model.
	// biome-ignore lint/correctness/useExhaustiveDependencies: once per change, when its model is the selected one.
	useEffect(() => {
		if (agentChange?.reasoning && agentChange.modelId === selectedModel?.id)
			setReasoningId(agentChange.reasoning);
	}, [agentChangedAt, session.agentSessionId, selectedModel?.id]);

	useEffect(() => {
		setOptimisticItems((current) => sendsNotInView(current, session.items));
	}, [session.items]);

	// Project setup: its request goes as soon as the new chat
	// can take it. A send block (no model connected, say) shows its fix after
	// a moment instead of the request waiting silently.
	const autoSendReady =
		autoSendAt !== null &&
		!needsComputer &&
		autoSend.current !== null &&
		// The new chat exists: a send before that is refused as "still opening".
		Boolean(session.agentSessionId) &&
		composerCanSend(autoSend.current.text, false);
	const autoSendWaiting =
		autoSendAt !== null &&
		autoSend.current !== null &&
		Boolean(session.agentSessionId) &&
		(needsComputer || Boolean(sendBlock));
	// biome-ignore lint/correctness/useExhaustiveDependencies: fires on readiness, sending the text it holds.
	useEffect(() => {
		const request = autoSend.current;
		if (request === null || !autoSendReady) return;
		autoSend.current = null;
		setAutoSendAt(null);
		onPrefillSent?.();
		sendText(request.text, undefined, request.messageId);
	}, [autoSendReady]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a block that outlasts loading is shown once.
	useEffect(() => {
		if (!autoSendWaiting) return;
		const timer = setTimeout(() => {
			const request = autoSend.current;
			if (request === null) return;
			autoSend.current = null;
			setAutoSendAt(null);
			onPrefillSent?.();
			sendText(request.text, undefined, request.messageId);
		}, 4000);
		return () => clearTimeout(timer);
	}, [autoSendWaiting]);

	// Mods reach the message box through the mod page (mod-page.ts), after their manifest allows it.
	const sendForMods = useRef<(text: string) => void>(() => undefined);
	sendForMods.current = (text) => sendText(text);
	useEffect(() => {
		if (side) return;
		return modPage.setComposer({
			insert: (text) =>
				setDraft((current) => (current.trim() ? `${current}\n${text}` : text)),
			send: (text) => sendForMods.current(text),
		});
	}, [side]);

	/** Sent before the account could run it: the text waits in the box, and goes by itself (send-when-ready.ts). */
	function waitToSend(typed: string) {
		if (side || followUpLayout || !typed.trim()) return;
		if (typed.trim() !== draft.trim()) takeBack({ text: typed, files: [] });
		keepWaitingMessage(window.sessionStorage, {
			text: typed.trim(),
			at: Date.now(),
		});
		setWaitingText(typed.trim());
	}
	const cannotSendYet =
		!selectedProject ||
		sendBlocked ||
		// Until the account is read, "can send" may only mean "can start a sign-in".
		!modelId ||
		!composerCanSend(draft, false);
	useEffect(() => {
		// An empty box is one whose text is still being restored.
		if (side || followUpLayout || !draft.trim()) return;
		const waiting = readWaitingMessage(window.sessionStorage, Date.now());
		const step = waitingMessageStep({ waiting, draft, blocked: cannotSendYet });
		if (step !== "send" && step !== "drop") return;
		dropWaitingMessage(window.sessionStorage);
		setWaitingText(null);
		if (step === "send") sendTextLatest.current(draft);
	}, [draft, cannotSendYet, followUpLayout, side]);

	const customizationOn = useCustomizationOn();
	const [changeCardFor, setChangeCardFor] = useState<string | null>(null);
	const hasTurn = timelineItems.length > 0;
	// Read after hydration: only this browser knows whether this is the first chat.
	useEffect(() => {
		const id = session.agentSessionId;
		if (side || ySquaredKind || !customizationOn || !id || !hasTurn) return;
		setChangeCardFor(takesFirstChatCard(id) ? id : null);
	}, [side, ySquaredKind, customizationOn, session.agentSessionId, hasTurn]);

	const lowMemory = useLowMemoryQuestion(
		newChat &&
			!side &&
			!ySquaredKind &&
			localModelChosen &&
			target?.here === true,
		Boolean(draft.trim()),
		localFolder ?? null,
	);
	// Typing in a Claude Code chat here starts its CLI, so the message finds it
	// connected. A draft only opened again starts nothing; what is typed before
	// this computer is known counts once it is.
	const [typing, setTyping] = useState(false);
	const readyChat =
		typing &&
		draft.trim() &&
		!busy &&
		!selectedHelper &&
		!ySquaredKind &&
		runsHere &&
		parseLocalRouteId(modelId)?.provider === "claude-code"
			? session.agentSessionId
			: null;
	// A new chat has no turn to start it as: this computer is told the folder.
	const readyIn = newChat && !side ? localFolder : null;
	const readyVariant = resolveReasoningLevel(selectedModel, reasoningId)?.id;
	// biome-ignore lint/correctness/useExhaustiveDependencies: each change of the draft keeps the waiting CLI longer.
	useEffect(() => {
		if (readyChat)
			readyOnComputer(readyChat, {
				modelId,
				...(readyVariant ? { variant: readyVariant } : {}),
				...(readyIn ? { newIn: readyIn } : {}),
			});
	}, [readyChat, modelId, readyVariant, readyIn, draft]);
	// The new chat goes elsewhere (the cloud, another provider): none waits for it.
	// Never on a send, whose turn takes the one that waits.
	const readiedNewChat = useRef<string | null>(null);
	if (readyChat && readyIn) readiedNewChat.current = readyChat;
	const goesElsewhere =
		newChat &&
		!(runsHere && parseLocalRouteId(modelId)?.provider === "claude-code");
	useEffect(() => {
		const readied = readiedNewChat.current;
		if (!goesElsewhere || !readied) return;
		readiedNewChat.current = null;
		endReadyOnComputer(readied);
	}, [goesElsewhere]);
	// Start in the cloud: the message goes once the chat is placed there, through
	// the cloud's own steps (its model, GitHub, the consent question).
	const cloudProject = cloudProjectOfFolder(
		lowMemory.shown?.repository,
		selectedProject,
		projects,
	);
	const [startingInCloud, setStartingInCloud] = useState<{
		draft: string;
		projectId: string;
	} | null>(null);
	useEffect(() => {
		if (startingInCloud === null) return;
		// Changed since: the person sends it themselves.
		if (draft !== startingInCloud.draft) return setStartingInCloud(null);
		if (newChatPlace?.kind !== "cloud" || localModelChosen) return;
		// Never into a project that does not hold the folder's repository.
		if (startingInCloud.projectId !== selectedProject?.id) return;
		setStartingInCloud(null);
		sendTextLatest.current(draft);
	}, [
		startingInCloud,
		newChatPlace,
		localModelChosen,
		draft,
		selectedProject?.id,
	]);

	function sendText(typed: string, continueOn?: string, messageId?: string) {
		const text = sendableDraft(typed);
		const projectNotice = text
			? composerProjectNotice({
					selectedProjectId: selectedProject?.id,
					desktop: desktopBridge() !== null,
				})
			: null;
		setNoProject(projectNotice);
		// The text stays in the box; it goes by itself once there is a project.
		if (projectNotice) {
			noteSendStopped("no_project");
			waitToSend(typed);
			return;
		}
		if (needsComputer && !signInHere) {
			// Say why its computer cannot take it (new chats from other devices
			// off there, or off), not to choose a computer that cannot be chosen.
			if (text) noteSendStopped("computer_away");
			setAttachmentError(
				folderProjectSendRefusal(
					computers.find(
						(choice) => choice.id === (projectComputer?.deviceId ?? targetId),
					),
				),
			);
			return;
		}
		// Nor while something stops it: say what, with its fix.
		const blocked = blockedSendAttempt(text, sendBlock);
		if (blocked) {
			setTriedBlock(blocked.kind);
			noteSendStopped(blocked.kind);
			// A computer missing from one read has its own, shorter wait (heldEnter).
			if (
				(blocked.kind === "no_model" || blocked.kind === "github") &&
				!enterMayWait(blocked, modelId)
			)
				waitToSend(typed);
			heldEnter.current =
				enterMayWait(blocked, modelId) && typed.trim() === draft.trim()
					? { text: draft, modelId, box: draftKey, at: Date.now() }
					: null;
			return;
		}
		heldEnter.current = null;
		// What the account can run is still being read: a click in the hello is not lost.
		if (greeting && text && !modelId) {
			noteSendStopped("models_loading");
			waitToSend(typed);
			return;
		}
		// A new chat goes where the person put it, or nowhere: the text stays.
		if (!goesWhereChosen) {
			if (typed.trim() !== draft.trim()) takeBack({ text: typed, files: [] });
			setWrongPlaceFor(draftKey);
			return;
		}
		setWrongPlaceFor(null);
		if (!composerCanSend(text, false) || attachmentError || sideUnavailable)
			return;
		// A new local chat names the folder it works in on this computer.
		const localPlace =
			!followUpLayout && !ySquaredKind && parseLocalRouteId(modelId) && target
				? localFolder
					? { deviceId: target.id, folder: localFolder }
					: null
				: undefined;
		if (localPlace === null) {
			// Refused before anything left the box: the message, its files and the
			// focus stay. A text sent from elsewhere (a mod, a link) joins it.
			if (typed.trim() !== draft.trim()) takeBack({ text: typed, files: [] });
			setFolderAskedFor(draftKey);
			noteSendStopped("no_folder");
			return;
		}
		setFolderAskedFor(null);
		// The Mac is low on memory: the person says where it starts. The text stays.
		if (localPlace && lowMemory.holds()) {
			noteSendStopped("low_memory");
			if (typed.trim() !== draft.trim()) takeBack({ text: typed, files: [] });
			return;
		}
		// It is going now, whoever sent it: nothing waits to send it again.
		dropWaitingMessage(window.sessionStorage);
		setWaitingText(null);
		const files = attachments;
		captureAnalytics("prompt_submitted", {
			runtime: harnessId,
			attempts: 1,
		});
		// Every send counts toward the "Star on GitHub" card, cloud or on this computer.
		recordMessageSent(messageCountStorage());
		const retry = unsentSend.current;
		const userMessageId =
			messageId ??
			(retry && sameSend(retry, text, files) ? retry.id : crypto.randomUUID());
		startInteraction("first_token", userMessageId);
		unsentSend.current = null;
		// The model of a send is the chat's from now on (kept when it opens again);
		// a new chat's draft keeps it until the chat has its id.
		const sentHarness = parseLocalRouteId(modelId) ? "api" : harnessId;
		if (session.agentSessionId)
			noteChatModelChoice(session.agentSessionId, sentHarness, modelId);
		else if (modelId)
			draftChoice.current = { harnessId: sentHarness, modelId, sent: true };
		setOptimisticItems((current) => [
			...current,
			{
				kind: "userMessage",
				id: SessionItemId(userMessageId),
				text,
				// Sent during a run (the commit included), the server holds it for the
				// turn's end; while only the commit remains it shows as sent.
				...(session.turnStatus === "running" ? { queued: true as const } : {}),
				// On its way to a computer's own queue: Send now, Edit and Remove
				// show once that queue has it (nothing could act on them before).
				...(session.turnStatus === "running" &&
				(parseLocalRouteId(modelId) ||
					parseLocalRouteId(session.listedModelId ?? ""))
					? { onComputer: true as const, changeable: false }
					: {}),
				...(files.length
					? {
							attachments: files.map((file) => {
								const id = crypto.randomUUID();
								return {
									id,
									name: safeAttachmentName(file.name),
									mediaType: file.type || "application/octet-stream",
									size: file.size,
									...sentFileFields(id, file),
								};
							}),
						}
					: {}),
			},
		]);
		// Nothing was sent: take the message back and return what the user typed.
		const unsend = (here: boolean) => {
			setOptimisticItems((current) =>
				current.filter((item) => item.id !== SessionItemId(userMessageId)),
			);
			// The person opened another chat meanwhile: it waits in its own chat's box.
			if (!here || !onPage.current)
				return returnedMessages.giveBack(draftKey, { text: typed, files });
			unsentSend.current = { id: userMessageId, text, files };
			takeBack({ text: typed, files });
		};
		const reasoning = resolveReasoningLevel(selectedModel, reasoningId);
		// Only a new chat's first message carries a base; the server ignores it later.
		const startBranch = followUpLayout ? null : baseBranch;
		const startSize = followUpLayout || !machineShown ? null : sizePick;
		// A chat only this computer holds: its first message makes its record on
		// the server (under the folder's project) and runs here, in the folder.
		const firstSendPlace = placement.data
			? localOnlySendPlace(placement.data)
			: null;
		// The server places the chat on the computer with this send: the
		// placement read while it was a new cloud draft must not outlive it (it
		// dropped the local models and reset the model for 30 s).
		if (localPlace && session.agentSessionId)
			queryClient.setQueryData(chatPlacementKey(session.agentSessionId), {
				place: "device" as const,
				deviceId: localPlace.deviceId,
				folder: localPlace.folder,
			});
		const send = async (encoded: readonly IncomingAttachment[]) => {
			let folderProjectId: string | undefined;
			let sendPlace = firstSendPlace;
			if (firstSendPlace) {
				// The first message is the intent to work in the folder: allow it
				// now (holding the history allowed nothing).
				const chosen = folderOverride.current;
				folderOverride.current = null;
				const local = desktopBridge()?.local;
				const step: FirstSendStep = chosen
					? { kind: "ready", folder: chosen.folder, note: chosen.note }
					: await prepareFirstSend({
							chatId: session.agentSessionId ?? "",
							folder: firstSendPlace.folder,
							allowed: allowedFolders,
							readAllowed: async () => (await local?.status())?.folders ?? [],
							allow: local?.allowChatFolder
								? (chatId) =>
										local.allowChatFolder?.(
											chatId,
										) as Promise<AllowChatFolderResult>
								: undefined,
						});
				if (step.kind === "choose") {
					unsend(true);
					setFolderChoice({ reason: step.reason, message: step.message });
					return;
				}
				setFolderChoice(null);
				setFolderNote(step.note);
				if (step.folder && step.folder !== firstSendPlace.folder)
					sendPlace = { ...firstSendPlace, folder: step.folder };
				void queryClient.invalidateQueries({
					queryKey: ["local-allowed-folders"],
				});
				try {
					folderProjectId = await ensureFolderProject(
						sendPlace?.folder ?? firstSendPlace.folder,
					);
				} catch {
					unsend(true);
					setAttachmentError(
						"Could not add this folder as a project. Try again.",
					);
					return;
				}
			}
			// Local-only mode: a new chat here belongs to its folder's project (made
			// now, with its Super agent), whatever project was selected; the server
			// lists no chat that lives only on this computer.
			const ownFolder = newChatFolderProject({
				localOnly: localOnlyActive(),
				here: target?.here === true,
				place: localPlace,
			});
			let ownProjectId: string | undefined;
			if (ownFolder) {
				try {
					ownProjectId = await ensureFolderProject(ownFolder);
				} catch {
					unsend(true);
					setAttachmentError(
						"Could not add this folder as a project. Try again.",
					);
					return;
				}
			}
			let letGo: (() => void) | undefined;
			return onSend(text, modelId, {
				...(localPlace
					? {
							localPlace: ownProjectId
								? { ...localPlace, projectId: ownProjectId }
								: localPlace,
						}
					: sendPlace && folderProjectId
						? { localPlace: { ...sendPlace, projectId: folderProjectId } }
						: {}),
				...(reasoning?.id ? { reasoningId: reasoning.id } : {}),
				// Only a speed the chosen model lists (one picked on another model must not follow it).
				...(speed &&
				selectedModel?.speeds?.some((option) => option.id === speed)
					? { speed }
					: {}),
				alternateContext:
					alternateContext && Boolean(selectedModel?.contextWindow),
				...(continueOn ? { continueOn } : {}),
				userMessageId,
				onWaiting: () => {
					letGo ??= returnedMessages.keepWhileWaiting(draftKey, typed);
				},
				...(encoded.length ? { attachments: encoded } : {}),
				...(startBranch ? { baseBranch: startBranch } : {}),
				...(startSize ? { machineSize: startSize } : {}),
			})?.then((result) => {
				letGo?.();
				if (result !== "sent") unsend(result === "unsent");
			});
		};
		clearSavedDraft();
		setDraft("");
		if (!files.length) {
			send([]);
			return;
		}
		setAttachments([]);
		encodeAttachments(files).then(send, (cause: unknown) => {
			setOptimisticItems((current) =>
				current.filter((item) => item.id !== SessionItemId(userMessageId)),
			);
			takeBack({ text: typed, files });
			setAttachmentError(
				cause instanceof Error ? cause.message : "Could not attach files.",
			);
		});
	}

	function sendDraft() {
		const command = slashPicked
			? (visibleSlashCommands[slashIndex] ?? draftCommand)
			: draftCommand;
		if (command) {
			runSlashCommand(command);
			return;
		}
		sendText(draft.trim());
	}

	function runSlashCommand(command: SlashCommand) {
		if (command.availability !== "ready") return;
		if (command.id === "mod" && command.modFolder) {
			setDraft("");
			modRuntime.emit(
				"command",
				{
					name: command.trigger.slice(1),
					argument: slashDraft?.argument ?? "",
				},
				command.modFolder,
			);
			return;
		}
		if (slashCommandOpensSideChat(command)) {
			onOpenInspector("side");
			setDraft("");
			return;
		}
		if (command.id === "custom" && command.template) {
			setDraft("");
			sendText(
				expandProjectCommand(command.template, slashDraft?.argument ?? ""),
			);
			return;
		}
		if (command.id === "compact") {
			setDraft("");
			sendText(COMPACT_COMMAND_TEXT);
			return;
		}
		if (command.id === "retry" && lastUserText) {
			setDraft("");
			sendText(lastUserText);
			return;
		}
		if (command.id === "model") {
			setDraft("");
			document.getElementById(MODEL_PICKER_ID)?.click();
			return;
		}
		if (
			command.id === "files" ||
			command.id === "diff" ||
			command.id === "terminal" ||
			command.id === "desktop"
		) {
			onOpenInspector(command.id);
			setDraft("");
		}
	}

	/** Esc in an empty composer stops the running turn, as in Codex and Claude Code. */
	function handleStopKey(event: KeyboardEvent<HTMLTextAreaElement>) {
		if (!stoppable || attachments.length) return false;
		if (
			!shortcutMatches(
				"stopFromComposer",
				event.nativeEvent,
				keyFocusOf(event.currentTarget),
				currentShortcutPlatform(),
			)
		)
			return false;
		event.preventDefault();
		onStop();
		return true;
	}

	/** Tab takes the suggestion into the box; it is never sent by itself. */
	function handleSuggestionKey(event: KeyboardEvent<HTMLTextAreaElement>) {
		if (
			!suggestion ||
			event.key !== "Tab" ||
			event.shiftKey ||
			event.altKey ||
			event.ctrlKey ||
			event.metaKey ||
			event.nativeEvent.isComposing
		)
			return false;
		event.preventDefault();
		acceptSuggestion();
		return true;
	}

	function acceptSuggestion() {
		if (!suggestion) return;
		setDraft(suggestion);
		setDismissedSuggestion(suggestionKey);
		textareaRef.current?.focus();
	}

	function handleComposerKey(event: KeyboardEvent<HTMLTextAreaElement>) {
		if (!slashDraft || visibleSlashCommands.length === 0) return false;
		if (event.key === "ArrowDown") {
			event.preventDefault();
			setSlashPicked(true);
			setSlashIndex((index) => (index + 1) % visibleSlashCommands.length);
			return true;
		}
		if (event.key === "ArrowUp") {
			event.preventDefault();
			setSlashPicked(true);
			setSlashIndex(
				(index) =>
					(index - 1 + visibleSlashCommands.length) %
					visibleSlashCommands.length,
			);
			return true;
		}
		if (event.key === "Escape") {
			// Close the menu; never erase what the user typed.
			event.preventDefault();
			setSlashMenuDismissed(draft);
			return true;
		}
		// Tab completes from the menu; Enter takes it only once the user moved
		// through it, otherwise the draft runs as an exact command or is sent.
		if (event.key === "Tab" || (event.key === "Enter" && slashPicked)) {
			const command = visibleSlashCommands[slashIndex];
			if (!command) return false;
			event.preventDefault();
			runSlashCommand(command);
			return true;
		}
		return false;
	}

	function chooseProject(id: string) {
		onSelectProject(id);
		// A repository picked on a computer draft runs in the cloud.
		const picked = projects.find((project) => project.id === id);
		if (localModelChosen && picked && !picked.localFolderId)
			chooseWhere(WHERE_CLOUD);
	}
	/** A new chat: its project is in the headline, and where it runs is under the box. */
	const headline = !followUpLayout && !side && !branchless && !ySquaredKind;
	/** The first visit's own screen asks for the first project (first-hello.tsx). */
	const helloAsks = greeting && !selectedProject;
	/** On a computer the project is a folder there. */
	const folderInHeadline = placedOnTarget;
	const contextRow = (
		<ProjectContext
			projects={projects}
			selectedProject={selectedProject}
			onSelectProject={chooseProject}
			projectPickerAdding={projectPickerAdding}
			onProjectPickerAddingChange={onProjectPickerAddingChange}
			projectLocked={followUpLayout}
			pickerInHeadline={headline}
			onSetUpEnvironment={onSetUpEnvironment}
			repairModel={
				selectedModel && (harnessId === "api" || harnessId === "codex")
					? {
							harness: harnessId,
							modelId: selectedModel.id,
							allowApi: false,
						}
					: undefined
			}
			repairModelLabel={selectedModel?.label}
			projectPickerOpen={projectPickerOpen}
			onProjectPickerOpenChange={onProjectPickerOpenChange}
			baseBranch={baseBranch}
			onBaseBranchChange={(branch) => {
				if (selectedProject)
					setBasePick({ projectId: selectedProject.id, branch });
			}}
			currentBranch={session.selectedBranch}
			branchless={branchless}
			onComputer={onComputer}
		>
			{!followUpLayout && !ySquaredKind && whereView.show ? (
				<WhereItRuns
					choices={computers}
					value={placedOnTarget && target ? target.id : WHERE_CLOUD}
					onChange={chooseWhere}
					hint={whereView.hint}
					onHint={() => onOpenSettings?.("computer")}
				/>
			) : null}
			{whereNotice ? (
				<span role="alert" className="session-attachment-error">
					{whereNotice}
				</span>
			) : null}
		</ProjectContext>
	);
	const projectPicker = (
		<ProjectPicker
			headline
			projects={projects}
			selectedProject={selectedProject}
			onSelectProject={chooseProject}
			adding={projectPickerAdding}
			onAddingChange={onProjectPickerAddingChange}
			open={projectPickerOpen}
			onOpenChange={onProjectPickerOpenChange}
		/>
	);

	return (
		<section
			className="session-launcher"
			aria-labelledby="session-title"
			data-layout={followUpLayout ? "chat" : "empty"}
			// The chat this view holds (absent until the page has taken it): what a driven run waits for.
			data-open-chat={session.agentSessionId ?? undefined}
		>
			<h1 id="session-title" className="sr-only">
				Session
			</h1>
			{selectedHelper && selectedTask ? (
				<>
					<div className="helper-view-header">
						<AgentIcon
							icon={selectedHelper.icon}
							color={selectedHelper.color}
						/>
						<span className="helper-view-name">{selectedHelper.name}</span>
						{selectedHelper.task ? (
							<span className="helper-view-task" title={selectedHelper.title}>
								{selectedHelper.task}
							</span>
						) : null}
						{selectedHelper.runsOn ? (
							<span className="agent-row-model">{selectedHelper.runsOn}</span>
						) : null}
						<button
							type="button"
							className="helper-view-back"
							onClick={() => openAgent(LEAD_ROW_ID)}
						>
							Back to Main
						</button>
					</div>
					<SessionTimeline
						key={selectedTask.id}
						items={selectedTask.items}
						olderItems={
							olderHelperItems && helperHasOlderItems(selectedTask)
								? {
										loading: olderHelperItems.loadingId === selectedTask.id,
										onLoad: () => olderHelperItems.onLoad(selectedTask.id),
									}
								: undefined
						}
						turnStatus={selectedTask.turnStatus}
						tasks={childTasks}
						taskParentId={selectedTask.id}
						helperLines={helperLines}
						senderName={parentName(selectedTask.parentSessionId)}
						queuedSteering={[
							...(selectedTask.queuedSteering ?? []).map((message) => ({
								id: message.id,
								from:
									message.from === "user"
										? "You"
										: parentName(selectedTask.parentSessionId),
								text: message.text,
							})),
							...helperOutbox
								.filter(
									(sent) =>
										sent.helperId === selectedTask.id &&
										!selectedTask.queuedSteering?.some(
											(message) =>
												message.from === "user" && message.text === sent.text,
										),
								)
								.map((sent) => ({ id: sent.id, from: "You", text: sent.text })),
						]}
						fill={followUpLayout}
						onOpenFile={onOpenFile}
					/>
				</>
			) : emptyState &&
				!setupHold &&
				(timelineItems.length === 0 || welcomeOnlyText(timelineItems)) &&
				turnStatus !== "running" ? (
				<div className="session-empty-state">
					{emptyState(
						(text) => sendText(text),
						welcomeOnlyText(timelineItems) ?? undefined,
						noProject !== null && !selectedProject,
					)}
				</div>
			) : (
				<SessionTimeline
					// Another chat opens as a new list, at its end.
					key={session.agentSessionId ?? "new"}
					setupProjectId={selectedProject?.id}
					recoveryControls={recoveryControls}
					tasks={childTasks}
					helperLines={helperLines}
					memoryActions={memoryActions}
					onContinue={() => sendText(CONTINUE_TEXT)}
					wayOn={
						rejectedKey && turnStatus !== "running"
							? rejectedKeyWayOn(rejectedKey, {
									disabled: busy || continueOn !== null,
									onReplace: onOpenSettings
										? () => onOpenSettings("agents", rejectedKey.connectionId)
										: undefined,
									onRetry: () => sendText(CONTINUE_TEXT),
									onContinue: continueOnPlan,
								})
							: null
					}
					items={timelineItems}
					turnStatus={turnStatus}
					connection={localConnection(localChats, modelPlaces.chatIsLocal)}
					turnPhase={session.turnPhase}
					fill={followUpLayout}
					onOpenFile={onOpenFile}
					onOpenCanvas={onOpenCanvas}
					secretActions={
						selectedProject
							? {
									// Saving a value starts no turn, and the answer queues behind a
									// running one, so a running turn must not lock the card: the
									// request ends the turn, but the status can lag or the turn can
									// have been re-run.
									disabled: busy,
									onSave: async ({ name, value, kind }) => {
										await saveProjectSecret({
											data: {
												projectId: selectedProject.id,
												name,
												value,
												kind,
											},
										});
									},
									onAnswer: (saved, skipped) =>
										sendText(secretsAnsweredText(saved, skipped)),
								}
							: undefined
					}
					pushActions={
						session.agentSessionId
							? {
									// Neither answer starts a turn, so a running turn does not block it.
									disabled: false,
									status: (itemId) =>
										pushHere(itemId, "status", () =>
											pushApprovalStatus({
												data: {
													sessionId: session.agentSessionId ?? "",
													itemId,
												},
											}),
										),
									push: (itemId) =>
										pushHere(itemId, "push", () =>
											placement.data?.place === "device"
												? pushLocally(session.agentSessionId ?? "", itemId)
												: pushApprovedChange({
														data: {
															sessionId: session.agentSessionId ?? "",
															itemId,
														},
													}),
										),
									// Only the project's owner: the setting refuses anyone else.
									...(selectedProject?.id || localOnlyFolder
										? {
												pushAlways: (itemId: string) =>
													pushHere(itemId, "always", () =>
														placement.data?.place === "device"
															? pushLocallyAlways(
																	session.agentSessionId ?? "",
																	itemId,
																)
															: pushApprovedChange({
																	data: {
																		sessionId: session.agentSessionId ?? "",
																		itemId,
																		always: true,
																	},
																}),
													),
											}
										: {}),
									cancel: (itemId) =>
										pushHere(itemId, "cancel", () =>
											cancelPushApproval({
												data: {
													sessionId: session.agentSessionId ?? "",
													itemId,
												},
											}),
										),
								}
							: undefined
					}
					questionActions={{
						...questionActionsState({ busy, turnStatus }),
						onAnswer: (text) => sendText(text),
					}}
					failoverActions={{
						disabled: busy || turnStatus === "running",
						onContinue: (key) => sendText(FAILOVER_CONTINUE_TEXT, key),
					}}
					trailing={
						setupHold
							? setupHold.render(
									!timelineItems.some(
										(item) => item.id === setupHold.messageId,
									),
								)
							: undefined
					}
					closing={
						changeCardFor !== null &&
						changeCardFor === session.agentSessionId ? (
							<ChangeAppCard
								onClose={() => {
									closeFirstChatCard();
									setChangeCardFor(null);
								}}
							/>
						) : undefined
					}
					readPastedText={loadPastedText}
					olderItems={olderItems}
					onReaderAtEnd={onReaderAtEnd}
				/>
			)}
			<div className="session-dock">
				{headline ? (
					helloAsks ? (
						projectPickerOpen ? (
							projectPicker
						) : null
					) : (
						<NewChatHeadline
							named={
								folderInHeadline
									? localFolder !== null
									: selectedProject !== undefined
							}
							note={headlineNote?.((text) => sendText(text))}
						>
							{folderInHeadline && target ? (
								<LocalFolderChip
									folders={target.folders}
									folder={localFolder}
									canAdd={target.here}
									projects={projects}
									onAdded={(project) => {
										chooseProject(project.id);
										setLocalFolderPick(null);
									}}
									open={projectPickerOpen}
									onOpenChange={onProjectPickerOpenChange}
									adding={projectPickerAdding}
									onAddingChange={onProjectPickerAddingChange}
									onFolderChange={(folder) => {
										// A folder this computer already made a project of is
										// that project: the chip and the project agree.
										const known = projectForFolder(
											readFolderProjects(),
											folder,
										);
										if (
											known &&
											known !== selectedProject?.id &&
											projects.some((project) => project.id === known)
										) {
											onSelectProject(known);
											setLocalFolderPick(null);
										} else
											setLocalFolderPick({
												deviceId: target.id,
												folder,
												projectId: selectedProject?.id,
											});
										setAttachmentError(null);
									}}
									onSessionReady={openImported}
								/>
							) : (
								projectPicker
							)}
						</NewChatHeadline>
					)
				) : !side &&
					visibleSlashCommands.length === 0 &&
					visibleMentions.length === 0 ? (
					contextRow
				) : null}
				{folderChoice ? (
					<FirstSendFolderChoice
						chatId={session.agentSessionId ?? ""}
						message={folderChoice.message}
						onChosen={(step) => {
							if (step.kind !== "ready") {
								setFolderChoice({ reason: step.reason, message: step.message });
								return;
							}
							folderOverride.current = {
								folder: step.folder ?? "",
								note: step.note,
							};
							setFolderChoice(null);
							// The message that was not sent goes now, to the folder chosen.
							const retry = unsentSend.current;
							if (retry) sendText(retry.text);
						}}
					/>
				) : folderNote ? (
					<div className="chat-place" data-kind="using-folder">
						{folderNote}
					</div>
				) : null}
				{!side &&
				followUpLayout &&
				!ySquaredKind &&
				session.agentSessionId &&
				!placement.data &&
				(placementWanted || opening) &&
				!placement.isError ? (
					// Holds the toggle's room while its place is read, so the chat does not jump when it lands.
					// Drawn by the server too, and shown only in the app (html[data-desktop], local-devices.css).
					<div className="chat-place chat-place-holding" aria-hidden="true" />
				) : null}
				{!side &&
				hydrated &&
				session.agentSessionId &&
				desktopBridge()?.computer ? (
					<Suspense fallback={null}>
						<ComputerUseBanner chatId={session.agentSessionId} />
					</Suspense>
				) : null}
				{/* A chat with no message yet is placed by the picker above: never both. */}
				{!side &&
				followUpLayout &&
				!ySquaredKind &&
				session.agentSessionId &&
				placement.data ? (
					<ChatPlace
						sessionId={session.agentSessionId}
						placement={placement.data}
						serverEnabled={computersQuery.data?.enabled}
						localOnly={computersQuery.data?.localOnly}
						devices={
							computersQuery.data?.enabled
								? withLiveFolders(computersQuery.data.devices, liveFolders)
								: []
						}
						local={here}
						repository={projectRepositoryName(selectedProject)}
						busy={busy || turnStatus === "running"}
						cloudBranch={session.selectedBranch ?? null}
						// After a move to a computer the composer holds that computer's
						// model: the one last used there when it is offered, else its
						// first (as a new chat does).
						onMovedToComputer={(deviceId) => {
							const computer = computers.find((c) => c.id === deviceId);
							const last = lastModelByHarness.api;
							const next =
								(last && computer?.models.some((model) => model.id === last)
									? last
									: computer?.models[0]?.id) ?? "";
							if (harnessId !== "api") onHarnessIdChange("api");
							chooseModel(next, "api");
							if (next)
								writeComposerChoice({ harnessId: "api", modelId: next });
							return next !== "";
						}}
						// The Cloud option asks the agent to plan the move; the person's
						// yes and the computer's confirmation come before anything moves.
						onAskAgentToMove={() =>
							sendText(
								projectRepositoryName(selectedProject)
									? MOVE_ASK_TEXT
									: MOVE_ASK_NO_REPOSITORY_TEXT,
							)
						}
					/>
				) : null}
				{lowMemory.shown ? (
					<LowMemoryCard
						load={lowMemory.shown}
						onCloud={
							cloudProject
								? () => {
										lowMemory.close();
										setStartingInCloud({ draft, projectId: cloudProject.id });
										if (cloudProject.id !== selectedProject?.id)
											onSelectProject(cloudProject.id);
										chooseWhere(WHERE_CLOUD);
									}
								: undefined
						}
						onRunHere={() => {
							lowMemory.runHere();
							sendText(draft.trim());
						}}
					/>
				) : null}
				<div className="composer-shell" data-slot="composer">
					<ComposerSignIn
						harnessReady={
							harnessReady || (localModelChosen && !newChatRefusedBy)
						}
						harnessId={newChatRefusedBy ?? harnessId}
						connection={session.connection}
						busy={busy}
						onConnect={onConnect}
					/>
					{goal ? (
						<div
							className="composer-goal"
							role="status"
							data-kind="goal-mode"
							title={goal.objective}
						>
							<Target size={13} aria-hidden="true" />
							<span className="composer-goal-label">Goal mode</span>
							<span className="composer-goal-objective">{goal.objective}</span>
							{goal.continuations > 0 ? (
								<span className="composer-goal-count">
									round {goal.continuations + 1}
								</span>
							) : null}
						</div>
					) : null}
					{side || !onCancelWait ? null : (
						<WakeLines
							waits={waits}
							helperName={(id) => identities.get(id)?.name}
							onCancel={onCancelWait}
						/>
					)}
					{withoutClaudeCode &&
					[modelId, session.listedModelId, lastModelByHarness.api].some(
						(id) => id && isClaudeCodeRoute(id),
					) ? (
						<p className="session-attachment-error" role="status">
							{Y_SQUARED_CLAUDE_CODE_NOTE}
						</p>
					) : null}
					{/* Above the composer, not in it: inside, the card lands in one cell of its grid and bends the composer. */}
					{shownSendBlock && !(noProject && !selectedProject) ? (
						<SendBlockStep
							block={shownSendBlock}
							onUseCloud={
								// A folder has no cloud to run in.
								folderProject
									? undefined
									: () =>
											cloudModels.length === 0
												? setCloudSetup(true)
												: chooseWhere(WHERE_CLOUD)
							}
							onComputer={
								signInHere ||
								// The app's first screen: this computer's own ways in first.
								(noModelYet && !selectedProject && !cloudSetup) ||
								(Boolean(target) &&
									ySquaredKind !== "cloud" &&
									(sideOnComputer ||
										localModelChosen ||
										placePick === target?.id ||
										(!newChat && modelPlaces.chatIsLocal)))
							}
							onFix={
								shownSendBlock.action === "model_picker" || onOpenSettings
									? openSendBlockFix
									: undefined
							}
						/>
					) : null}
					{selectedHelper ? null : (
						<QueuedTray
							items={timelineItems}
							stopping={stopping}
							onRemove={onRemoveQueued}
							onEdit={onEditQueued}
							onSend={onSendQueued}
						/>
					)}
					{/* biome-ignore lint/a11y/noStaticElementInteractions: a drop target for files; the paperclip does the same by keyboard. */}
					<div
						className="session-composer"
						data-control="composer-box"
						// Files dropped on the composer attach like the paperclip
						// (helpers take text only).
						onDragOver={(event) => {
							if (!selectedHelper && carriesFiles(event.dataTransfer))
								event.preventDefault();
						}}
						onDrop={(event) => {
							const files = droppedFiles(event.dataTransfer);
							if (selectedHelper || files.length === 0) return;
							event.preventDefault();
							attachFiles(files);
						}}
					>
						{visibleMentions.length > 0 ? (
							<MentionPopover
								agents={visibleMentions}
								activeIndex={mentionIndex}
								onHover={setMentionIndex}
								onSelect={pickMention}
							/>
						) : visibleSlashCommands.length > 0 ? (
							<SlashCommandPalette
								commands={visibleSlashCommands}
								activeIndex={slashIndex}
								onHover={setSlashIndex}
								onSelect={runSlashCommand}
							/>
						) : null}

						{attachments.length > 0 && (
							<ul className="attachment-tiles" aria-label="Attached files">
								{attachments.map((file, index) => {
									const key = `${file.name}-${file.lastModified}-${file.size}`;
									const remove = () => {
										const next = attachments.filter(
											(_, fileIndex) => fileIndex !== index,
										);
										setAttachments(next);
										setAttachmentError(
											attachmentLimitError(next, bigFilesElsewhere),
										);
										textareaRef.current?.focus();
									};
									const pasted = pastedFileText(file);
									return pasted !== undefined &&
										isPastedText({ name: file.name, mediaType: file.type }) ? (
										<PastedTextTile key={key} text={pasted} onRemove={remove} />
									) : (
										<FileTile
											key={key}
											name={file.name}
											mediaType={file.type}
											size={file.size}
											onRemove={remove}
										/>
									);
								})}
							</ul>
						)}
						<TaskInput
							id={inputId}
							draftKey={draftKey}
							textareaRef={textareaRef}
							onCaretChange={setCaret}
							value={draft}
							suggestion={suggestion}
							onAcceptSuggestion={acceptSuggestion}
							onChange={(value) => {
								if (value.trim()) noteFirstStep("typed");
								// Typing dismisses the suggestion for good.
								if (value && offeredSuggestion)
									setDismissedSuggestion(suggestionKey);
								setDraft(value);
								setTyping(true);
								if (helperError) setHelperError(null);
							}}
							onSubmit={selectedHelper ? sendDraftToHelper : sendDraft}
							// While a turn shows as running, Enter queues behind the last send.
							busy={busy && turnStatus !== "running" && !selectedHelper}
							placeholder={
								selectedHelper
									? `Message ${selectedHelper.name}…`
									: side
										? "Ask while Main works…"
										: agents.lead.status === "free"
											? agents.helpers.some((row) => row.status === "working")
												? "Ask Main anything while subagents work"
												: "Ask Main anything while commands run"
											: setupPlaceholder
												? setupPlaceholder
												: continuedChatAwaitsMessage(items)
													? "Continue where you left off…"
													: followUpLayout
														? "Follow up…"
														: "Describe a task"
							}
							onKeyDown={(event) =>
								handleMentionKey(event) ||
								handleDictationKey(event) ||
								(!selectedHelper && handleComposerKey(event)) ||
								(!selectedHelper && handleStopKey(event)) ||
								handleSuggestionKey(event)
							}
							onPaste={(event) => {
								// Helpers take text only; a large paste there stays inline.
								if (selectedHelper) return;
								const images = pastedImages(event.clipboardData);
								if (images.kind === "attach") {
									event.preventDefault();
									attachFiles(images.files);
									return;
								}
								if (images.kind === "unsupported") {
									event.preventDefault();
									setAttachmentError(images.message);
									return;
								}
								const text = event.clipboardData.getData("text/plain");
								if (!isLargePaste(text)) return;
								event.preventDefault();
								attachFiles([
									pastedTextFile(
										text,
										nextPastedTextNumber(attachments.map((file) => file.name)),
									),
								]);
							}}
						/>
						{forkPreparing ? (
							<p className="model-provider-notice">Preparing workspace</p>
						) : forkStatus.data?.state === "failed" ? (
							<p className="session-attachment-error" role="alert">
								{forkStatus.data.message}{" "}
								<button
									type="button"
									className="session-inline-action"
									disabled={forkRetrying}
									onClick={() => void retryForkCopy()}
								>
									Retry
								</button>
							</p>
						) : null}
						{helperError ? (
							<p className="session-attachment-error" role="alert">
								{helperError}
							</p>
						) : null}
						{noProject && !selectedProject && !greeting ? (
							<p className="session-attachment-error" role="alert">
								{noProject}{" "}
								<button
									type="button"
									className="session-inline-action"
									onClick={() => onProjectPickerOpenChange?.(true)}
								>
									{desktopBridge() ? "Choose project" : "Choose repository"}
								</button>
							</p>
						) : null}
						{folderAskedFor === draftKey &&
						newChat &&
						localModelChosen &&
						!localFolder ? (
							<p className="session-attachment-error" role="alert">
								Choose a folder for this chat.
							</p>
						) : null}
						{wrongPlaceFor === draftKey && !goesWhereChosen ? (
							<p className="session-attachment-error" role="alert">
								Choose a model for this chat.
							</p>
						) : null}
						{attachmentError || sideUnavailable ? (
							<p className="session-attachment-error" role="alert">
								{attachmentError || sideUnavailable}
							</p>
						) : null}
						{dictation.state.kind === "off" && dictation.state.problem ? (
							<p className="session-attachment-error" role="alert">
								{dictation.state.problem}
							</p>
						) : null}
						<div className="session-toolbar" data-control="composer-toolbar">
							<SessionControls
								agentSessionId={session.agentSessionId}
								machine={
									machineShown && machine ? (
										<MachineSizePicker
											value={machineSizeShown}
											has={followUpLayout ? machineSizeShown : null}
											onChange={(size) => {
												if (!followUpLayout) return setSizePick(size);
												setGrowingTo(size);
												void machine
													.onResize(size)
													.finally(() => setGrowingTo(null));
											}}
										/>
									) : null
								}
								contextIndicator={
									selectedTask ? (
										// A sub-agent has its own context window: show its own.
										selectedTask.contextUsage ? (
											<ContextUsage {...selectedTask.contextUsage} />
										) : null
									) : harnessId === "codex" ||
										(claudeRoute && session.agentSessionId) ||
										recordedContextUsage(session.items) ? (
										<ContextUsage
											selectedCapacity={
												// Claude Code says itself how much of the window it uses.
												claudeCompacts
													? undefined
													: (chosenContextWindow(
															selectedModel?.contextWindow ?? undefined,
															alternateContext,
														) ?? selectedModel?.contextCapacity)
											}
											modelChanged={modelId !== session.listedModelId}
											onCompact={
												slashCommands.some(
													(command) =>
														command.id === "compact" &&
														command.availability === "ready",
												)
													? () => sendText(COMPACT_COMMAND_TEXT)
													: undefined
											}
											context={
												session.usage?.context ??
												recordedContextUsage(session.items)?.context
											}
											compacting={
												session.usage?.compacting ??
												recordedContextUsage(session.items)?.compacting
											}
										/>
									) : null
								}
								providerConnected={
									harnessReady ||
									(harnessId === "codex" && session.snapshotAvailable)
								}
								catalogStatus={
									catalog.isPending
										? "loading"
										: catalog.isError
											? "error"
											: "ready"
								}
								onConnect={
									catalog.isError
										? () => {
												void catalog.refetch();
											}
										: onConnect
								}
								harnessId={harnessId}
								onHarnessIdChange={(id) => {
									// The model of the same click is that harness's (chooseModel).
									pickHarness.current = id;
									onHarnessIdChange(id);
								}}
								models={localOnlyPicker ? localModels : models}
								withoutClaudeCode={withoutClaudeCode}
								localModels={localOnlyPicker ? localPickerModels : []}
								localOnly={localOnlyPicker}
								localOnline={target?.online ?? true}
								onAddLocalKey={
									target?.here && onOpenSettings
										? () => onOpenSettings("computer")
										: undefined
								}
								localName={target && !target.here ? target.name : undefined}
								localComputerName={
									target?.here ? target.hostname : target?.name
								}
								modelId={modelId}
								listedModelId={modelId || session.listedModelId}
								onModelIdChange={(id) => {
									chooseModel(id);
									writeComposerChoice({
										harnessId: pickHarness.current,
										modelId: id,
									});
									// A chat on this computer keeps this pick with its own copy.
									void noteChatModel(session.agentSessionId, id);
								}}
								reasoningId={reasoningId}
								onReasoningIdChange={setReasoningId}
								speed={speed}
								onSpeedChange={(next, forModelId) => {
									// A speed chosen for another model than the chosen one takes
									// that model first (the reset on a model change then keeps it).
									if (forModelId && forModelId !== modelId) {
										pendingSpeed.current = next;
										chooseModel(forModelId);
										writeComposerChoice({
											harnessId: pickHarness.current,
											modelId: forModelId,
										});
										return;
									}
									setSpeed(next);
								}}
								alternateContext={alternateContext}
								onAlternateContextChange={setAlternateContext}
								onAttachFiles={attachFiles}
							/>
							<DictationButton
								state={dictation.state}
								onToggle={dictation.toggle}
							/>
							{stoppable || stopsHelpers ? (
								<button
									type="button"
									className="session-send"
									aria-label={stopsHelpers ? "Stop subagents" : "Stop"}
									data-control="stop"
									title={
										stopsHelpers
											? "Stop subagents"
											: titleWithShortcut("Stop this run", stopShortcutHint)
									}
									onClick={onStop}
								>
									<span className="send-face send-face-stop">
										<Square className="size-3.5" fill="currentColor" />
									</span>
								</button>
							) : null}
							{selectedHelper ? (
								<button
									type="button"
									className="session-send"
									aria-label={`Send to ${selectedHelper.name}`}
									data-control="send"
									disabled={!draft.trim() || !selectedHelper.messageable}
									title={
										selectedHelper.messageable
											? "Send; it reads it at its next step"
											: "It has finished"
									}
									onClick={sendDraftToHelper}
								>
									<span className="send-face">
										<ArrowUp className="size-4" />
									</span>
								</button>
							) : !(stoppable || stopsHelpers) ||
								draft.trim() ||
								attachments.length ? (
								<button
									type="button"
									className="session-send"
									aria-label="Send"
									data-control="send"
									// Before hydration: ready once the composer has text (data-has-text, session-composer.css).
									data-ready-with-text={
										!hydrated &&
										sendTakesPress({
											text: "text",
											canSend: composerCanSend("text", false),
											blocked: sendBlock !== null,
										})
											? "true"
											: undefined
									}
									disabled={
										Boolean(attachmentError) ||
										Boolean(sideUnavailable) ||
										(draftCommand
											? draftCommand.availability !== "ready"
											: !sendTakesPress({
													text: draft,
													canSend: composerCanSend(
														sendableDraft(draft.trim()),
														false,
													),
													blocked: sendBlock !== null,
												}))
									}
									title={
										sendBlock
											? sendBlock.message
											: turnStatus === "running"
												? "Queue in this chat"
												: canResumeFollowUp
													? "Resume and send"
													: harnessReady
														? session.canSend
															? "Send task"
															: "Wait for this harness to finish starting"
														: composerCanStartSignIn({
																	harnessId,
																	connection: session.connection,
																	snapshotAvailable: session.snapshotAvailable,
																	busy,
																	draft,
																	slashDraft: Boolean(draftCommand),
																})
															? "Send"
															: harnessRequiresAccountLogin(harnessId)
																? `Sign in to ${agentProviderById(harnessId).name} to start a session`
																: `Connect ${agentProviderById(harnessId).name} to start a session`
									}
									onClick={sendDraft}
								>
									<span className="send-face">
										<ArrowUp className="size-4" />
									</span>
								</button>
							) : null}
						</div>
						{selectedModel?.notice ? (
							<p className="model-provider-notice">{selectedModel.notice}</p>
						) : null}
					</div>
				</div>
				{headline && !helloAsks ? contextRow : null}
				{side ? null : (
					<AgentPanel
						lead={agents.lead}
						helpers={agents.helpers}
						background={agents.background}
						selectedId={selectedHelper ? selectedHelper.id : LEAD_ROW_ID}
						onSelect={openAgent}
						stoppable={localHelperIds}
						onStop={stopLocalHelper}
					/>
				)}
			</div>
		</section>
	);
}

function sameSend(
	send: { readonly text: string; readonly files: readonly File[] },
	text: string,
	files: readonly File[],
) {
	return (
		send.text === text &&
		send.files.length === files.length &&
		send.files.every((file, index) => file === files[index])
	);
}

/** The side chat: the same chat view as Main, sending to its own session. */
export function SideChat({
	projectId,
	parent,
	parentTurnStatus,
	harnessId,
	onHarnessIdChange,
	onConnect,
	onOpenInspector,
	onOpenFile,
	projects,
	selectedProject,
	loadedCatalog,
}: {
	projectId?: string;
	parent: PublicCodexSession;
	parentTurnStatus: SessionTurnStatus;
	harnessId: AgentProviderId;
	onHarnessIdChange: (id: AgentProviderId) => void;
	onConnect: () => void;
	onOpenInspector: (view: InspectorView) => void;
	onOpenFile?: OpenFile;
	projects: Project[];
	selectedProject?: Project;
	loadedCatalog?: OpenChatSide["catalog"];
}) {
	const chat = useSideChat({ projectId, parent, harnessId });
	// The side chat runs where Main runs; until that is read, a chat whose last
	// model is a local one counts as on its computer (never the cloud).
	const parentLocal = Boolean(
		parent.listedModelId && parseLocalRouteId(parent.listedModelId),
	);
	const parentPlacement = useChatPlacement(parent.agentSessionId, true);
	const parentPlace: SideChatParentPlace =
		parentPlacement.data?.place === "device"
			? { place: "device", deviceId: parentPlacement.data.deviceId }
			: parentPlacement.data?.place === "cloud" || !parentLocal
				? { place: "cloud" }
				: { place: "device", deviceId: null };
	useEffect(() => {
		document.getElementById(SIDE_COMPOSER_INPUT_ID)?.focus();
	}, []);
	return (
		<SideChatFrame parentTurnStatus={parentTurnStatus}>
			<SessionLauncher
				variant="side"
				parentPlace={parentPlace}
				session={chat.session}
				busy={chat.pending}
				harnessId={harnessId}
				onHarnessIdChange={onHarnessIdChange}
				onSend={(text, modelId, options) =>
					chat.send(text, modelId, {
						...(options?.reasoningId
							? { reasoningId: options.reasoningId }
							: {}),
						...(options?.speed ? { speed: options.speed } : {}),
						...(options?.alternateContext !== undefined
							? { alternateContext: options.alternateContext }
							: {}),
						...(options?.userMessageId
							? { userMessageId: options.userMessageId }
							: {}),
						...(options?.attachments?.length
							? { attachments: options.attachments }
							: {}),
					})
				}
				onConnect={onConnect}
				onStop={chat.stop}
				onOpenInspector={onOpenInspector}
				onOpenFile={onOpenFile}
				projects={projects}
				selectedProject={selectedProject}
				onSelectProject={() => {}}
				loadedCatalog={loadedCatalog}
				onRemoveQueued={chat.removeQueued}
				onEditQueued={chat.editQueued}
				onSendQueued={chat.sendQueued}
			/>
		</SideChatFrame>
	);
}
