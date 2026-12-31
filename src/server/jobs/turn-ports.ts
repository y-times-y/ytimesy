import type { WakeInput } from "#/domain/chat-wake";
import type { ClaudeRunnerBox } from "#/domain/claude-runner";
import type { HarnessVariant } from "#/domain/harness-variant";
import type { HtmlPreviewPort } from "#/domain/html-render";
import type { OwnMachineAnswer, OwnMachineRequest } from "#/domain/own-machine";
import type { OwnModelRequest } from "#/domain/own-model";
import type { SessionItem } from "#/domain/session-item";
import type {
	AgentSessionRecord,
	agentSessionMetadataForOwner,
	descendantTokenUsageItemsForOwner,
} from "../adapters/agent-sessions";
import type { completedLifecycleContinuations } from "../adapters/agent-task-command-receipts";
import type {
	releaseHeldAgentTaskEvents,
	saveAgentTaskResultAndEvent,
} from "../adapters/agent-task-events";
import type { captureServerAnalytics } from "../adapters/analytics";
import type {
	apiTurnCancelRequested,
	checkpointApiTurn,
	clearTurnBoxToolIdentity,
	finalizeApiTurn,
	otherRunningTurnOnMachine,
	publishApiTurnProgress,
	recordTurnBoxToolIdentity,
	renewApiTurn,
	replaceSettledTurnItem,
	turnBoxToolIdentity,
} from "../adapters/api-turns";
import type { reserveApiTokens } from "../adapters/api-usage-budget";
import type { pinnedClaudeRunner } from "../adapters/claude-runner-placement";
import type { claudeSubscriptionStatus } from "../adapters/claude-subscription";
import type { warmCodexSubscriptionCatalog } from "../adapters/codex-subscription";
import type { archiveModelContext } from "../adapters/context-archives";
import type { conversationPointCodeRef } from "../adapters/conversation-recovery";
import type { coordinateConversationTurn } from "../adapters/conversation-turn-control";
import type {
	harnessVariantForUser,
	isDevEvalUser,
} from "../adapters/dev-eval-users";
import type { gitPushRequests } from "../adapters/git-push-requests";
import type {
	assertEvaluationActive,
	evaluationRunForTask,
	recordEvaluationUsage,
	reserveEvaluationRequest,
} from "../adapters/harness-evaluation";
import type { projectImportedSessions } from "../adapters/local-imports";
import type { connectableMcpServers } from "../adapters/mcp-servers";
import type { loadModelConnection } from "../adapters/model-connections";
import type { deliverNextSuggestion } from "../adapters/next-suggestion-delivery";
import type {
	enabledPluginSkillIndex,
	pluginSkillBody,
} from "../adapters/plugin-installs";
import type {
	readPreparedCheckoutDirectory,
	readProjectDerivedValue,
	readSessionDerivedValue,
	savePreparedCheckoutDirectory,
	saveSessionDerivedValue,
} from "../adapters/prepared-checkout";
import type { replyRenderersForUser } from "../adapters/reply-renderers";
import type { injectServerPeerMessages } from "../adapters/server-peer-inbox";
import type {
	recordSubagentStep,
	subagentAncestors,
} from "../adapters/subagents";
import type { LimitRotation } from "../adapters/subscription-accounts";
import type { readVerificationBaseline } from "../adapters/turn-verification";
import type { noteUserHub } from "../adapters/user-hub-notes";
import type { projectYMode } from "../adapters/y-mode";
import type { noteCrewWaiting } from "../adapters/y-squared-crew-client";
import type { hasManagedCodexAuth } from "../auth/codex-managed-auth";
import type { ApiModelAccess } from "../services/api-agent-runtime";
import type { deferredApiTurnWorkspace } from "../services/api-turn-workspace";
import type { ClaudeCodeTurnHost } from "../services/claude-code-turn";
import type { ensureConversationCodePoint } from "../services/conversation-recovery";
import type { TurnGuard } from "../services/harness-lifecycle-hooks";
import type { MachineGitStep } from "../services/machine-git";
import type { McpConnection } from "../services/mcp-tools";
import type { materializeMessageAttachments } from "../services/message-attachments";
import type { FailoverPlan } from "../services/model-failover";
import type { OwnModelAnswer } from "../services/own-model";
import type { RunningTurnSettings } from "../services/own-model-cloud";
import type { recordCloudProjectReport } from "../services/project-knowledge";
import type {
	loadAgentProjectSecrets,
	saveAccountWideSecret,
	saveVisibleProjectSecret,
	setSecretDescription,
	writeAgentProjectSecrets,
} from "../services/project-secrets";
import type { withPushResultNotices } from "../services/push-approval";
import type { startQueuedUserTurn } from "../services/queued-user-messages";
import type { SubagentToolDeps } from "../services/subagent-tools";
import type { PeerSendAnswer } from "../services/thread-peer-paid";
import type { commitSessionTurn } from "../services/turn-commit";
import type { subagentMemory, turnMemory } from "../services/turn-memory";
import type { WorkspaceMachines } from "../services/workspace-machines";
import type { YSquaredToolDeps } from "../services/y-squared-tools";
import type { SpentPlan } from "./local-plan-switch";
import type { enqueueAgentTaskEvent } from "./queue";

/**
 * Everything `runApiTurn` persists or reads through a database-backed
 * module, as one explicit object (docs/turn-runner-boxes.md, "Turn ports").
 * Two implementations:
 *
 * - `localTurnPorts` (turn-ports-local.ts): the modules themselves, for the
 *   chat's Durable Object. Behaviour is exactly what runApiTurn did when it
 *   imported them.
 * - `boxTurnPorts` (turn-box-ports.ts): the edge's thin-client API, for a
 *   turn runner box that holds no database URL, provider key or vault key.
 *
 * Each member has the type of the function it replaces, so call sites did
 * not change. This file imports types only, so a box can load it without
 * loading a database adapter.
 */
export interface TurnPorts {
	// The turn row: lease, saved progress, stop.
	readonly renewApiTurn: typeof renewApiTurn;
	readonly checkpointApiTurn: typeof checkpointApiTurn;
	readonly publishApiTurnProgress: typeof publishApiTurnProgress;
	readonly finalizeApiTurn: typeof finalizeApiTurn;
	readonly apiTurnCancelRequested: typeof apiTurnCancelRequested;
	readonly reserveApiTokens: typeof reserveApiTokens;
	readonly replaceSettledTurnItem: typeof replaceSettledTurnItem;
	/** A finished turn's suggestion and its request's tokens (next-suggestion-delivery.ts). */
	readonly deliverNextSuggestion: typeof deliverNextSuggestion;
	/** A box keeps its edge connection open until a request started before finalize answered. */
	readonly holdForRequest?: (request: Promise<unknown>) => void;
	readonly otherRunningTurnOnMachine: typeof otherRunningTurnOnMachine;
	readonly turnBoxToolIdentity: typeof turnBoxToolIdentity;
	readonly recordTurnBoxToolIdentity: typeof recordTurnBoxToolIdentity;
	readonly clearTurnBoxToolIdentity: typeof clearTurnBoxToolIdentity;
	readonly coordinateConversationTurn: typeof coordinateConversationTurn;

	// Session, project and user reads.
	readonly agentSessionMetadataForOwner: typeof agentSessionMetadataForOwner;
	readonly subagentAncestors: typeof subagentAncestors;
	readonly projectImportedSessions: typeof projectImportedSessions;
	readonly projectYMode: typeof projectYMode;
	readonly loadModelConnection: typeof loadModelConnection;
	readonly completedLifecycleContinuations: typeof completedLifecycleContinuations;
	readonly conversationPointCodeRef: typeof conversationPointCodeRef;
	readonly readVerificationBaseline: typeof readVerificationBaseline;
	readonly readPreparedCheckoutDirectory: typeof readPreparedCheckoutDirectory;
	readonly savePreparedCheckoutDirectory: typeof savePreparedCheckoutDirectory;
	readonly readProjectDerivedValue: typeof readProjectDerivedValue;
	readonly readSessionDerivedValue: typeof readSessionDerivedValue;
	readonly saveSessionDerivedValue: typeof saveSessionDerivedValue;
	readonly enabledPluginSkillIndex: typeof enabledPluginSkillIndex;
	readonly pluginSkillBody: typeof pluginSkillBody;
	readonly harnessVariantForUser: typeof harnessVariantForUser;
	readonly isDevEvalUser: typeof isDevEvalUser;
	readonly connectableMcpServers: typeof connectableMcpServers;
	/** The person's reply-block renderers (mods); absent, the agent hears of none. */
	readonly replyRenderers?: typeof replyRenderersForUser;

	// Events, relays and usage.
	readonly saveAgentTaskResultAndEvent: typeof saveAgentTaskResultAndEvent;
	readonly releaseHeldAgentTaskEvents: typeof releaseHeldAgentTaskEvents;
	readonly enqueueAgentTaskEvent: typeof enqueueAgentTaskEvent;
	readonly captureServerAnalytics: typeof captureServerAnalytics;
	readonly noteUserHub: typeof noteUserHub;
	readonly noteCrewWaiting: typeof noteCrewWaiting;
	readonly injectServerPeerMessages: typeof injectServerPeerMessages;
	readonly archiveModelContext: typeof archiveModelContext;
	readonly recordCloudProjectReport: typeof recordCloudProjectReport;

	// Harness evaluation runs (they stay in Durable Objects).
	readonly evaluationRunForTask: typeof evaluationRunForTask;
	readonly assertEvaluationActive: typeof assertEvaluationActive;
	readonly recordEvaluationUsage: typeof recordEvaluationUsage;
	readonly reserveEvaluationRequest: typeof reserveEvaluationRequest;

	// Subscription routes (Claude Code, Codex): never run on a box.
	readonly pinnedClaudeRunner: typeof pinnedClaudeRunner;
	readonly claudeSubscriptionStatus: typeof claudeSubscriptionStatus;
	readonly warmCodexSubscriptionCatalog: typeof warmCodexSubscriptionCatalog;
	readonly hasManagedCodexAuth: typeof hasManagedCodexAuth;
	/**
	 * Several accounts of one subscription provider: pick the chat's account
	 * before a turn, switch to the next one on a plan limit. Optional: absent,
	 * the account in use serves the turn as it always has.
	 */
	readonly subscriptionAccounts?: {
		readonly prepare: (
			provider: "codex" | "claude" | "grok",
			turn: { id: string; user_id: string; session_id: string },
		) => Promise<{ label: string; switched: boolean } | null>;
		readonly rotate: (
			provider: "codex" | "claude" | "grok",
			turn: { user_id: string },
			reportedResetAt: number | null,
		) => Promise<LimitRotation>;
	};

	/**
	 * Set on a box: how the model is reached (the edge's proxy with the turn's
	 * current grant). Unset in the Durable Object, which holds the key.
	 */
	readonly modelAccess?: ApiModelAccess;
	/**
	 * Set on a user's own computer (a local chat, docs/local-execution.md):
	 * what of the harness variant it cannot run (helper chats, the fusion
	 * lead and Y create chats through the database), and the tools it does
	 * not offer (they need a cloud machine or the database). Unset elsewhere.
	 */
	readonly variantOverride?: Partial<HarnessVariant>;
	readonly hiddenTools?: readonly string[];
	/**
	 * Only a computer's turn has it: whether the server keeps no content for
	 * this chat (the turn starts ahead of the server's answer, so before it arrives this is the send's own expectation). The edge serves no helper
	 * port for such a chat, so the turn offers no agent tools.
	 */
	readonly contentStaysHere?: () => boolean;
	/**
	 * Only a computer's turn has it: the messages sent to this turn now, kept in
	 * the app's queue. The turn is told as one comes and drops a model call that
	 * has not run a tool; its next call reads it (injectServerPeerMessages).
	 */
	readonly queuedSends?: Pick<
		import("./local-queue").QueuedSendsLink,
		"released" | "onRelease"
	>;
	/** Only a runner box's (and a computer's) turn has it: its last lease renewal said that a message sent now waits on the server. */
	readonly sentMessageWaiting?: () => boolean;
	/** The app's own helper store serves this turn: a chat whose content stays here still has helpers. */
	readonly localHelpers?: () => boolean;
	/**
	 * Only a computer's turn has it: moving this chat to the cloud
	 * (move_to_cloud, services/move-to-cloud-tool.ts), done by the device.
	 */
	readonly moveToCloud?: import("../services/move-to-cloud-tool").MoveToCloudPorts;

	// Services whose work is database or vault backed plus the workspace.
	readonly gitPushRequests: typeof gitPushRequests;
	readonly loadAgentProjectSecrets: typeof loadAgentProjectSecrets;
	readonly saveAccountWideSecret: typeof saveAccountWideSecret;
	readonly saveVisibleProjectSecret: typeof saveVisibleProjectSecret;
	readonly setSecretDescription: typeof setSecretDescription;
	readonly writeAgentProjectSecrets: typeof writeAgentProjectSecrets;
	/** Writes attached files onto the chat's VM (from private storage). */
	readonly materializeMessageAttachments: typeof materializeMessageAttachments;
	readonly startQueuedUserTurn: typeof startQueuedUserTurn;
	readonly commitSessionTurn: typeof commitSessionTurn;
	readonly ensureConversationCodePoint: typeof ensureConversationCodePoint;

	/**
	 * The turn's workspace preparation (bind the chat's machine, check out the
	 * repository, baselines). A box does not prepare it: the edge's
	 * `vm/ensure` already did (turn-box-vm-edge.ts `prepare`).
	 */
	readonly deferredApiTurnWorkspace: typeof deferredApiTurnWorkspace;
	/**
	 * Set on a box: starts the chat's workspace (the edge's vm/ensure) as soon
	 * as the turn knows its chat, for `deferredApiTurnWorkspace` to take.
	 */
	readonly warmWorkspace?: (owner: {
		readonly providerRef: string | null;
	}) => void;
	/** Cross-chat memory (reads the database, clones a repo onto the VM). Off on a box (documented decision). */
	readonly turnMemory: typeof turnMemory;
	readonly subagentMemory: typeof subagentMemory;
	/** Notices for push cards answered meanwhile (reads the push request table). */
	readonly withPushResultNotices: typeof withPushResultNotices;
	/**
	 * Set on a box: the agent tools' database and helper-VM operations, served
	 * by the edge (turn-box-subagent-port.ts). Unset in the Durable Object,
	 * where the tools call them directly.
	 */
	readonly subagentToolDeps?: Partial<SubagentToolDeps>;
	/**
	 * Set on a computer: its port calls end when its turn is settled, so a
	 * helper's report is saved before finalize (the edge files it after).
	 */
	readonly reportBeforeFinalize?: boolean;
	/**
	 * Set on a computer: a writer helper's patch is applied to its lead's
	 * checkout (the chat's worktree) when it reports, and the lead's turn
	 * commits what a helper brought even when the lead changed nothing itself.
	 */
	readonly integrateHelperPatches?: boolean;
	/**
	 * Set on a box: the turn's MCP tools, listed and called by the edge
	 * (turn-box-mcp-port.ts), so no server credential reaches the box. Unset
	 * in the Durable Object, which connects to the servers itself.
	 */
	readonly mcpTools?: (signal: AbortSignal) => Promise<McpConnection>;
	/**
	 * Set by a runner that guards its own turns (the desktop app's Customize
	 * chat: the page checked after each change, no finish while checks fail).
	 */
	readonly turnGuard?: TurnGuard;
	/**
	 * Set on a box: runs one of the tools whose work needs a secret value or a
	 * record the box must not hold (save/describe a secret, push approval) on
	 * the edge (turn-box-tool-port.ts). Unset in the Durable Object.
	 */
	/**
	 * Set on a box: plain git on the VM through the edge, which holds the git
	 * proxy's secret (turn-box-machine-git-port.ts). Unset in the Durable
	 * Object, which sets git up itself (machine-git.ts).
	 */
	/**
	 * Set on a box: the super agent's (Y²) tool operations through the edge
	 * (turn-box-y-squared-port.ts). Unset in the Durable Object.
	 */
	readonly ySquaredToolDeps?: Partial<YSquaredToolDeps>;
	/**
	 * Set on a computer: this turn runs on that computer (device-turn-ports.ts),
	 * so Y² there reads every thread but sends only to threads on it.
	 */
	readonly ySquaredComputer?: true;
	/**
	 * read_thread's read of another thread of the project (thread-peer-read.ts):
	 * here in the Durable Object, through the edge on a box.
	 */
	/** message_thread's send to another thread (sendPeerMessage); `machines` only where the turn has them (the edge uses its own). */
	readonly peerThreadSend: (input: {
		readonly userId: string;
		readonly projectId: string;
		readonly selfId: string;
		readonly id: string;
		readonly text: string;
		readonly mode: "queue" | "steer";
		/** The exchange it belongs to and its hop (src/domain/agent-exchange.ts). */
		readonly exchangeId: string;
		readonly hop: number;
		readonly turnId: string;
		readonly machines?: WorkspaceMachines;
	}) => Promise<PeerSendAnswer>;
	/** wake_me's answer, from where the chat's wakes are kept (chat-wake.ts). */
	readonly wakes: (input: {
		readonly userId: string;
		readonly sessionId: string;
		readonly input: WakeInput;
	}) => Promise<string>;
	/** Only a computer's turn has it: whether this computer would wake its helpers. Unset elsewhere: they are woken. */
	readonly wakesHelpers?: () => boolean;
	/**
	 * A helper's turn completed: true when it still waits to be woken
	 * (domain/helper-wait.ts) and was put to waiting, so nothing is reported.
	 */
	readonly parkWaitingHelper: (
		helper: AgentSessionRecord,
		items: readonly SessionItem[],
	) => Promise<boolean>;
	/** change_machine's answer, from where the thread's machine is known (own-machine.ts). */
	readonly ownMachine: (input: {
		readonly userId: string;
		readonly sessionId: string;
		readonly request: OwnMachineRequest;
		/** The turn's own machines; a box has none, the edge uses its own. */
		readonly machines?: WorkspaceMachines;
	}) => Promise<OwnMachineAnswer>;
	/** change_model's answer, from where the chat is kept (own-model.ts). */
	readonly ownModel: (input: {
		readonly userId: string;
		readonly sessionId: string;
		readonly request: OwnModelRequest;
		readonly running: RunningTurnSettings;
	}) => Promise<OwnModelAnswer>;
	readonly peerThreadRead: (input: {
		readonly userId: string;
		readonly projectId: string;
		readonly selfId: string;
		/** Absent: the project's other threads. */
		readonly id?: string;
	}) => Promise<string>;
	/**
	 * Set on a box: the failover plan, made by the edge from the turn's own
	 * row (model-failover.ts reads the user's connections and preferences).
	 */
	readonly planFailover?: (input: {
		readonly reason: string;
		readonly child: boolean;
		readonly allowCustom: boolean;
	}) => Promise<FailoverPlan>;
	/** Set on a box: a helper's step count and its helpers' token use (guardSubagentStep's deps). */
	readonly helperStepDeps?: {
		readonly recordStep: typeof recordSubagentStep;
		readonly descendantUsage: typeof descendantTokenUsageItemsForOwner;
	};
	/**
	 * Set on a box: a helper's report to its parent is written by the edge
	 * when the turn settles (turn-box-edge-work.ts): it comes after finalize,
	 * where the box's port calls are no longer lease-checked.
	 */
	readonly helperReportsAtSettle?: boolean;
	/**
	 * Set where there is no database (a turn server, a computer): the failed
	 * turn's cause goes to the edge with its last write, and the edge records
	 * it. Unset elsewhere: recorded here (services/interruption-monitoring.ts).
	 */
	readonly turnFailed?: (cause: string) => void;
	/**
	 * A computer's own chat whose subscription is used up: true when the same
	 * turn goes on with another one (local-plan-switch.ts).
	 */
	readonly planSpent?: (stopped: SpentPlan) => Promise<boolean>;
	/**
	 * Set on a turn server and on a computer: neither has a database to read
	 * the write pressure from (services/write-pressure.ts), so their progress
	 * writes never slow down for it. Unset elsewhere: the shared reading in
	 * adapters/write-pressure-live.ts.
	 */
	readonly writePressure?: {
		readonly factor: () => number;
		readonly sampleIfDue: () => Promise<void>;
	};
	/**
	 * Set on a box: the edge pauses the chat's machine once the turn settled
	 * (turn-box-edge-work.ts), after the lease the box's pause route needs.
	 */
	readonly machinePauseAtSettle?: boolean;
	readonly machineGit?: (owner: {
		userId: string;
		id: string;
	}) => MachineGitStep | null;
	/** Set on a box: a canvas's highest saved revision, read by the edge (canvas-revisions.ts). */
	readonly savedCanvasRevision?: (title: string) => Promise<number>;
	/** Set on the desktop app: draws an inline page for html_preview (html-render.ts); absent: structure checks only. */
	readonly htmlPreview?: HtmlPreviewPort;
	/**
	 * A Claude Code turn on a turn runner box: the runner the edge chose for
	 * it and the step's way through the edge (turn-box-claude-port.ts). Absent
	 * in the chat's Durable Object.
	 */
	readonly claudeBox?: {
		readonly runner: (facts: {
			readonly reader: boolean;
			readonly ySquared: boolean;
		}) => Promise<ClaudeRunnerBox | null>;
		readonly host: ClaudeCodeTurnHost;
	};
	readonly remoteTool?: (
		name: string,
		input: unknown,
		cwd?: string,
	) => Promise<unknown>;
}

export type TurnPortName = keyof TurnPorts;

/** A port the box has no edge endpoint for yet (docs/turn-runner-boxes.md). */
export class TurnPortUnavailable extends Error {
	constructor(readonly port: string) {
		super(
			`${port} is not available on a turn runner box (no edge endpoint yet).`,
		);
		this.name = "TurnPortUnavailable";
	}
}

/**
 * The edge answered a box's port call with an error status (not one of the
 * typed refusals): a 5xx or 429 is the edge or the chat's object restarting.
 */
export class TurnPortFailed extends Error {
	constructor(
		readonly port: string,
		readonly status: number,
	) {
		super(`Turn port ${port} failed (${status}).`);
		this.name = "TurnPortFailed";
	}
}
