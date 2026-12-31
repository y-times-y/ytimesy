import { pendingPlanId } from "./agent-plan";
import type { AgentTodo } from "./agent-todos";
import type { ApiTokenUsage } from "./api-token-usage";
import type { BackgroundCommandRecord } from "./background-command";
import type { ChatEvent } from "./chat-event";
import { isInternalChildTaskMessage } from "./child-task-activity";
import type { CodexUsage } from "./codex-usage";
import { redactShortened } from "./diff-shorten";
import {
	ENVIRONMENT_SETUP_TITLE,
	isEnvironmentSetupPrompt,
} from "./environment-setup";
import type { Goal } from "./goal";
import type { HandoffFiles, HandoffSummary } from "./handoff-summary";
import { SessionItemId } from "./ids";
import { type LiveStep, liveStepOf } from "./live-step";
import type { LocalAgent } from "./local-import-view";
import type { MemoryRecall, SavedMemoryLine } from "./memory-marker";
import type { MessageAttachment } from "./message-attachment";
import type { FailoverReason } from "./model-failover";
import type { NextSuggestion } from "./next-suggestion";
import type { OwnModelChange } from "./own-model";
import type { PushApprovalRequest, PushResult } from "./push-approval";
import { visibleRuntimeUserText } from "./runtime-handoff";
import type { RequestableSecretKind, RequestedSecret } from "./secret-request";
import {
	fileChangesFromShellCommand,
	remainingShellCommandAfterWrites,
} from "./shell-file-change";
import type { UserQuestion } from "./user-question";

export type SessionTurnStatus = "idle" | "running" | "completed" | "failed";

export type ToolActivityStatus =
	| "inProgress"
	| "completed"
	| "failed"
	| "declined";

/**
 * Who wrote a message into a chat, set where the message is written:
 * "person" only by a road that carries what the person typed (a composer) or
 * picked. Every other writer names itself. Absent on messages stored before
 * the mark existed. Only "person" may approve something (isPersonsMessage).
 */
export type MessageSender =
	| "person"
	| "super-agent"
	/** A helper's report to its lead. */
	| "helper"
	/** A lead's task or message to its helper. */
	| "lead"
	/** ytimesy waking the chat (a schedule, a settled thread, a finished command). */
	| "wake"
	/** ytimesy's own message (a project's setup, a pull request's chat). */
	| "app";

/** The senders whose message starts a turn nobody asked for just now. */
export const WAKE_SENDERS = ["wake", "helper"] as const;
export const wokeItself = (sentBy: MessageSender | undefined) =>
	WAKE_SENDERS.some((sender) => sender === sentBy);

export type UserMessageItem = {
	readonly contextUsage?: Pick<CodexUsage, "context" | "compacting">;
	readonly apiUsage?: ApiTokenUsage;
	/** The next message this turn suggested (next-suggestion.ts); not model history. */
	readonly nextSuggestion?: NextSuggestion;
	readonly kind: "userMessage";
	readonly id: SessionItemId;
	readonly text: string;
	readonly sentBy?: MessageSender;
	/** Files sent with the message; bytes stay in private storage. */
	readonly attachments?: readonly MessageAttachment[];
	/** The user approved the agent's proposed plan; edits are unlocked. */
	readonly approvesPlan?: true;
	/** Cross-chat memory read for this request; the model saw it as a separate part. */
	readonly memory?: MemoryRecall;
	/**
	 * Client only (never stored): sent from this page and no server view holds
	 * it yet after a while; shown with a subtle "Sending…" until one does.
	 */
	readonly sending?: true;
	/**
	 * Client only: still held by no server view after SEND_STALLED_AFTER_MS. The
	 * page says so plainly instead of showing "Sending…" for minutes; the message
	 * stays shown and a send of the same text again is the retry.
	 */
	readonly sendStalled?: true;
	/** Sent while a turn ran; it waits in this chat until Send or the turn's end. */
	readonly queued?: true;
	/** Send was pressed; the next model step takes it. Only set on a waiting message. */
	readonly released?: true;
	/**
	 * Waits for the project's environment (being set up, or failed): it goes
	 * by itself once the environment is ready. Only set on a waiting message.
	 */
	readonly heldForSetup?: true;
	/**
	 * Client only: waits in this computer's own queue (a chat that runs here),
	 * not the server's.
	 */
	readonly onComputer?: true;
	/**
	 * Only with `onComputer`. True: the app holding it takes Send now and Edit.
	 * Absent: an app from before those, which only takes it back. False: no app
	 * has it yet (a browser's message on its way), so nothing can change it.
	 */
	readonly changeable?: boolean;
	readonly timing?: {
		readonly startedAt: number;
		readonly completedAt?: number;
	};
};

export type AgentMessageItem = {
	readonly kind: "agentMessage";
	readonly id: SessionItemId;
	readonly text: string;
	readonly streaming?: boolean;
	readonly phase?: "commentary" | "final_answer";
};

export type ReasoningItem = {
	readonly kind: "reasoning";
	readonly id: SessionItemId;
	readonly summaries: readonly string[];
	readonly durationSeconds?: number;
	/** Not a thought but what the agent is doing right now: the page's working line, never a row. */
	readonly step?: LiveStep;
};

export type PlanItem = {
	readonly kind: "plan";
	readonly id: SessionItemId;
	readonly text: string;
	readonly todos?: readonly AgentTodo[];
};

/** A plan the agent proposed with propose_plan; the turn ended to wait for the user. */
export type PlanProposalItem = {
	readonly kind: "planProposal";
	readonly id: SessionItemId;
	readonly text: string;
};

/**
 * Project secrets the agent asked for with request_project_secret, in one
 * card; the turn ended to wait for the user. Chats from before the list
 * carry one name (read both with requestedSecrets).
 */
export type SecretRequestItem =
	| {
			readonly kind: "secretRequest";
			readonly id: SessionItemId;
			readonly secrets: readonly RequestedSecret[];
	  }
	| {
			readonly kind: "secretRequest";
			readonly id: SessionItemId;
			readonly name: string;
			readonly secretKind: RequestableSecretKind;
			readonly reason: string;
	  };

/**
 * A push to a repository's default branch the agent asked the user to approve
 * with request_push_approval; the turn ended to wait for Push or Cancel.
 */
export type PushApprovalItem = {
	readonly kind: "pushApproval";
	readonly id: SessionItemId;
} & PushApprovalRequest;

/**
 * The agent needed the desktop while ytimesy computer use was off and asked
 * for it with request_computer_use: a Turn on computer use button. The card
 * learns whether the switch is on from the app, not from the transcript.
 */
export type ComputerUseRequestItem = {
	readonly kind: "computerUseRequest";
	readonly id: SessionItemId;
	readonly reason: string;
};

/** Questions the agent asked with ask_user; the turn ended to wait for the user's choice. */
export type UserQuestionItem = {
	readonly kind: "userQuestion";
	readonly id: SessionItemId;
	readonly questions: readonly UserQuestion[];
	/**
	 * Set by ytimesy when it asks before a model that bills an API key
	 * (paid-model.ts): the one model a yes covers. An agent's own question
	 * (ask_user) never has it.
	 */
	readonly paidModel?: { readonly id: string; readonly label: string };
};

/**
 * An HTML document the agent showed the user with the canvas tool (canvas.ts):
 * one revision of the canvas with this title. Rendered only in a sandboxed
 * frame. `html` is null once newer revisions used the chat's canvas budget.
 */
export type CanvasItem = {
	readonly kind: "canvas";
	readonly id: SessionItemId;
	readonly title: string;
	readonly revision: number;
	readonly html: string | null;
	/** A page read left `html` out; read the item whole by id (sessionItemDetailForOwner). */
	readonly htmlOmitted?: boolean;
	readonly detailSession?: string;
	/** The workspace file it was read from, when the agent passed a path. */
	readonly path?: string;
	/**
	 * In Y²'s chat (show_canvas): the thread that owns this canvas, and the
	 * item's id there. Feedback on it goes to that thread (canvasFeedbackMessage).
	 */
	readonly ownerThreadId?: string;
	readonly ownerItemId?: string;
	/**
	 * A page shown inline in the thread (html-render.ts), not a canvas of the
	 * panel: drawn in the message at this height, never listed with the
	 * chat's canvases. Older items have none.
	 */
	readonly inline?: { readonly height: number };
};

/** Memory lines this turn added: by the agent's own commits or the save hook after it. */
export type MemorySaveItem = {
	readonly kind: "memorySave";
	readonly id: SessionItemId;
	readonly lines: readonly SavedMemoryLine[];
};

export type CommandExecutionItem = {
	readonly kind: "commandExecution";
	readonly id: SessionItemId;
	readonly command: string;
	readonly cwd: string | null;
	readonly status: ToolActivityStatus;
	readonly output: string | null;
	readonly exitCode: number | null;
};

export type FileChangeEntry = {
	readonly path: string;
	readonly change: "add" | "delete" | "update";
	readonly additions: number;
	readonly deletions: number;
	/** The diff, shortened when it is long; null for a file that has none (a video). */
	readonly preview: string | null;
	/** Bytes of a file that is not text, where known. */
	readonly size?: number;
};

export type FileChangeItem = {
	readonly kind: "fileChange";
	readonly id: SessionItemId;
	readonly status: ToolActivityStatus;
	readonly changes: readonly FileChangeEntry[];
};

export type McpToolCallItem = {
	readonly kind: "mcpToolCall";
	readonly id: SessionItemId;
	readonly server: string;
	readonly tool: string;
	readonly status: Exclude<ToolActivityStatus, "declined">;
};

export type DynamicToolCallItem = {
	readonly kind: "dynamicToolCall";
	readonly id: SessionItemId;
	readonly tool: string;
	readonly input?: string;
	readonly output?: string;
	/** A page read cut `input`/`output` (head and tail kept); read the item whole by id when its card opens. */
	readonly truncated?: boolean;
	/** The chat that holds the whole item (set with `truncated`). */
	readonly detailSession?: string;
	readonly status: Exclude<ToolActivityStatus, "declined">;
	/** Set when the call started a background command (background-command.ts). */
	readonly background?: BackgroundCommandRecord;
};

export type WebSearchItem = {
	readonly kind: "webSearch";
	readonly id: SessionItemId;
	readonly query: string | null;
};

export type ErrorSessionItem = {
	readonly kind: "error";
	readonly id: SessionItemId;
	readonly message: string;
	/** Why, for the owner: a machine failure's raw cause, redacted. Not shown in the chat. */
	readonly cause?: string;
	/** The way on the chat offers with the message: Claude Code is signed out, or was cut off twice. */
	readonly needs?: "claude-code-sign-in" | "continue";
};

/**
 * The turn moved to another model route because its own was unavailable, or
 * (awaiting approval) stopped before moving onto a paid API key.
 */
export type ModelSwitchItem = {
	readonly kind: "modelSwitch";
	readonly id: SessionItemId;
	readonly message: string;
	/** A failover's reason, or lead mode fusion's sidekick switching models at a compaction. */
	readonly reason: FailoverReason | "sidekick-escalation";
	readonly from: { readonly model: string; readonly connection: string };
	readonly to: {
		readonly model: string;
		readonly connection: string;
		/** The route's key (`<connection>|<model>`), sent back to continue on it. */
		readonly key: string;
	};
	readonly state: "switched" | "awaitingApproval";
	/** The failing route's error, redacted and at most 300 characters (not shown). */
	readonly cause?: string;
	/** The turn's usage before the switch; usage after it was served by `to`. */
	readonly usageBefore?: ApiTokenUsage;
	/** A usage-limit switch: when the ChatGPT plan said it resets (epoch ms). */
	readonly resetsAt?: number;
	/** The chat stays on this model, and the composer follows it (local-plan-switch.ts). */
	readonly modelChange?: OwnModelChange;
};

/** A server note about the turn, such as why its changes were not pushed to GitHub. */
export type NoticeSessionItem = {
	readonly kind: "notice";
	readonly id: SessionItemId;
	readonly message: string;
	/** A background command's exit (background-command.ts). */
	readonly background?: true;
	/** The user stopped the turn (turn-end.ts). */
	readonly stopped?: true;
	/**
	 * The silent start of a wake-up turn the server began (a helper's report,
	 * a background command's exit), standing in for its hidden message
	 * (childTaskPublicItems). It shows nothing; it ends the turn before it.
	 */
	readonly wake?: true;
	/** The wake the chat's agent had set for itself: shown as one line. */
	readonly event?: ChatEvent;
	readonly timing?: UserMessageItem["timing"];
	/**
	 * The turn's pull request handoff (pull-request-handoff-item.ts): pushing
	 * and opening it continue after the turn shows as done, so the chat says
	 * so until GitHub answers, then links the pull request.
	 */
	readonly pullRequest?: PullRequestHandoffState;
	/** How a push approval card (request_push_approval) was answered. */
	readonly pushResult?: PushResult;
	/**
	 * The turn answered and is committing its changes ("Saving changes…",
	 * turn-saving.ts); removed before the turn is marked done.
	 */
	readonly savingChanges?: true;
	/**
	 * The machine could not start yet (the provider's limit) and the turn is
	 * waiting and retrying: a calm "Starting machine…" line, not an error
	 * (turn-machine-status.ts). Removed when the step runs again.
	 */
	readonly startingMachine?: true;
	/**
	 * The turn's goal (goal-notice.ts): the model started goal mode, so the
	 * harness keeps it working until it marks the goal complete or blocked.
	 */
	readonly goal?: { readonly state: Goal; readonly toolMark: number };
	/** The agent changed its own model or reasoning (own-model.ts). */
	readonly modelChange?: OwnModelChange;
};

export type PullRequestHandoffState =
	| {
			readonly state: "opening";
			/** When the handoff started (epoch ms); an old one is no longer shown. */
			readonly since: number;
	  }
	| {
			readonly state: "opened";
			readonly number: number;
			readonly url: string;
			readonly draft: boolean;
			/** Opened by this turn, not an open one it pushed to. */
			readonly created: boolean;
	  };

/**
 * The start of a chat continued from a local agent session ("Continue your
 * agent session"). The timeline shows one compact card; the model reads
 * `context` as prior conversation (api-conversation.ts).
 */
export type HandoffSessionItem = {
	readonly kind: "handoff";
	readonly id: SessionItemId;
	readonly tool: LocalAgent;
	readonly title: string;
	/** Turns in the local session. */
	readonly turns: number;
	/** The local session's last activity (ISO). */
	readonly at: string;
	/** The handoff as the model reads it (handoffContextText); never rendered. */
	readonly context: string;
	/** The ytimesy/... branch the CLI pushed (the chat's branch). */
	readonly branch?: string;
	/** The card's goal / where it stopped / next lines and its details (older chats have none). */
	readonly summary?: HandoffSummary;
	/** What the CLI pushed and left out, paths only and bounded. */
	readonly files?: HandoffFiles;
};

export type UnknownSessionItem = {
	readonly kind: "unknown";
	readonly id: SessionItemId;
	readonly type: string;
};

export type SessionItem =
	| UserMessageItem
	| AgentMessageItem
	| ReasoningItem
	| PlanItem
	| PlanProposalItem
	| SecretRequestItem
	| PushApprovalItem
	| ComputerUseRequestItem
	| UserQuestionItem
	| CanvasItem
	| MemorySaveItem
	| CommandExecutionItem
	| FileChangeItem
	| McpToolCallItem
	| DynamicToolCallItem
	| WebSearchItem
	| ErrorSessionItem
	| ModelSwitchItem
	| NoticeSessionItem
	| HandoffSessionItem
	| UnknownSessionItem;

export function isTurnRunning(status: SessionTurnStatus): boolean {
	return status === "running";
}

/**
 * The chat open as a message goes out. The composer may wait between Enter and
 * the send (it makes the folder's project first), so what it showed at Enter
 * can be old: a new chat whose id landed in that wait is the open chat. Without
 * it the message went to a chat of its own and the page stayed on the empty one.
 * Any other chat opened meanwhile never takes the message.
 */
export function openChatForSend(input: {
	/** The open chat when Enter was pressed. */
	readonly shownChatId?: string | null;
	/** The open chat now. */
	readonly selectedChatId?: string | null;
	/** The chat New chat made last. */
	readonly createdChatId?: string | null;
}): string | undefined {
	if (input.shownChatId) return input.shownChatId;
	return input.selectedChatId && input.selectedChatId === input.createdChatId
		? input.selectedChatId
		: undefined;
}

/**
 * Where the composer submit goes. A running chat keeps the follow-up: treating
 * it as a new-chat draft dropped the session id and the server opened another
 * chat. A turn already on screen whose id has not landed yet is held, so a
 * second send does not open one either.
 */
export function composerSubmitTarget(input: {
	readonly newChatDraft: boolean;
	readonly openChatId?: string;
	readonly turnStatus: SessionTurnStatus;
	/**
	 * A new chat's own id is still being made (the page asked for it a moment
	 * ago): a message sent now would make a chat of its own, then the id that
	 * lands takes the screen from it and the next message makes a second one.
	 */
	readonly chatBeingCreated?: boolean;
}): {
	readonly startsNewChat: boolean;
	readonly sessionId?: string;
	readonly waitForChat?: boolean;
} {
	if (input.openChatId && isTurnRunning(input.turnStatus)) {
		return { startsNewChat: false, sessionId: input.openChatId };
	}
	if (isTurnRunning(input.turnStatus)) {
		return { startsNewChat: false, waitForChat: true };
	}
	if (input.chatBeingCreated && !input.openChatId && !input.newChatDraft) {
		return { startsNewChat: false, waitForChat: true };
	}
	if (input.newChatDraft) return { startsNewChat: true };
	return {
		startsNewChat: false,
		...(input.openChatId ? { sessionId: input.openChatId } : {}),
	};
}

export function liveActivityStatus(
	item: SessionItem,
): ToolActivityStatus | null {
	if (
		item.kind === "commandExecution" ||
		item.kind === "fileChange" ||
		item.kind === "mcpToolCall" ||
		item.kind === "dynamicToolCall"
	) {
		return item.status;
	}
	if (item.kind === "reasoning" && item.durationSeconds == null) {
		return "inProgress";
	}
	return null;
}

/** The item that shows what a computer's turn committed (its diff); null when nothing changed. */
export function committedChangesItem(
	turnId: string,
	changes: readonly FileChangeEntry[] | undefined,
	/** Secret values the diffs must not carry (a file the agent wrote one into). */
	redact: readonly string[] = [],
): FileChangeItem | null {
	if (!changes || changes.length === 0) return null;
	const secrets = redact.filter((value) => value.length > 0);
	return {
		kind: "fileChange",
		id: SessionItemId(`${turnId}:changes`),
		status: "completed",
		changes:
			secrets.length === 0
				? changes
				: changes.map((change) => ({
						...change,
						preview:
							change.preview === null
								? null
								: secrets.reduce(redactShortened, change.preview),
					})),
	};
}

export function fileChangesFromSessionItems(
	items: readonly SessionItem[],
): readonly FileChangeEntry[] {
	const latestByPath = new Map<string, FileChangeEntry>();
	for (const item of items) {
		if (item.kind !== "commandExecution") continue;
		for (const change of fileChangesFromShellCommand(item.command)) {
			latestByPath.set(change.path, change);
		}
	}
	for (const item of items) {
		if (item.kind !== "fileChange") continue;
		for (const change of item.changes) {
			latestByPath.set(change.path, change);
		}
	}
	return [...latestByPath.values()];
}

export function lastUserMessageText(
	items: readonly SessionItem[],
): string | null {
	for (let index = items.length - 1; index >= 0; index -= 1) {
		const item = items[index];
		if (
			item?.kind === "userMessage" &&
			item.text.trim() &&
			!isWorkspacePreamble(item.text) &&
			!isInternalChildTaskMessage(item.text)
		) {
			return item.text;
		}
	}
	return null;
}

export function lastAgentMessageText(
	items: readonly SessionItem[],
): string | null {
	for (let index = items.length - 1; index >= 0; index -= 1) {
		const item = items[index];
		if (item?.kind === "agentMessage" && item.text.trim()) return item.text;
	}
	return null;
}

export function sessionItemsFromUnknown(value: unknown): SessionItem[] {
	return Array.isArray(value)
		? normalizeRuntimeUserMessages(value as SessionItem[])
		: [];
}

function normalizeRuntimeUserMessages(
	items: readonly SessionItem[],
): SessionItem[] {
	return items.map((item) =>
		item.kind === "userMessage"
			? { ...item, text: visibleRuntimeUserText(item.text) }
			: item,
	);
}

/** The transcript already holds the message this send (by its id) adds. */
export function sendWasQueued(
	items: readonly SessionItem[],
	messageId: string | undefined,
): boolean {
	return Boolean(
		messageId &&
			items.some(
				(item) => item.kind === "userMessage" && item.id === messageId,
			),
	);
}

/**
 * Adds the user's message once. The message id is the send's identity, so a
 * replayed request adds nothing while a deliberate repeat ("continue") is new.
 */
export function sessionItemsQueuedWithUser(
	items: readonly SessionItem[],
	text: string,
	messageId?: string,
	approvesPlan?: boolean,
	attachments?: readonly MessageAttachment[],
	sentBy?: MessageSender,
): SessionItem[] {
	if (sendWasQueued(items, messageId)) return [...items];
	// An approval repeats the same words each time; it is a duplicate only once nothing waits.
	if (approvesPlan && !pendingPlanId(items)) return [...items];
	const item = queuedUserItem(
		text,
		messageId ?? `queued-user-${items.length}-${text.trim().length}`,
		approvesPlan,
		attachments,
		sentBy,
	);
	return item ? [...items, item] : [...items];
}

/**
 * Earlier waiting messages delivered together with a send as one turn: each
 * keeps its own bubble, ahead of the send's. A message already in the
 * transcript (by id) is not added twice.
 */
export function sessionItemsWithMergedUsers(
	items: readonly SessionItem[],
	merged: readonly UserMessageItem[] | undefined,
): SessionItem[] {
	let next = [...items];
	for (const item of merged ?? [])
		if (!sendWasQueued(next, item.id)) next = [...next, item];
	return next;
}

/**
 * What a send adds after the chat's stored transcript: the items of `sent`
 * (the send's view of the chat with its messages added) that `held` did not
 * have. A send holds at most the chat's latest page (often only its row, no
 * items), so it appends these in the database and never writes the transcript
 * whole: writing `sent` would replace every turn it did not read.
 */
export function sendAppendedItems(
	held: readonly SessionItem[],
	sent: readonly SessionItem[],
): SessionItem[] {
	const known = new Set(held.map((item) => item.id));
	return sent.filter((item) => !known.has(item.id));
}

/**
 * The user's message a send adds to the transcript (sessionItemsQueuedWithUser
 * without the transcript: a send that appends it in the database). Null for
 * an empty message.
 */
export function queuedUserItem(
	text: string,
	id: string,
	approvesPlan?: boolean,
	attachments?: readonly MessageAttachment[],
	sentBy?: MessageSender,
): UserMessageItem | null {
	const queued = text.trim();
	if (!queued) return null;
	return {
		kind: "userMessage",
		id: SessionItemId(id),
		text: queued,
		...(sentBy ? { sentBy } : {}),
		...(attachments?.length ? { attachments } : {}),
		...(approvesPlan ? { approvesPlan: true as const } : {}),
		timing: { startedAt: Date.now() },
	};
}

function lastUserMessage(
	items: readonly SessionItem[],
): UserMessageItem | null {
	for (let index = items.length - 1; index >= 0; index -= 1) {
		const item = items[index];
		if (
			item?.kind === "userMessage" &&
			item.text.trim() &&
			!isWorkspacePreamble(item.text) &&
			!isInternalChildTaskMessage(item.text)
		) {
			return item;
		}
	}
	return null;
}

/**
 * The open chat right after a recovery the server confirmed. A restore of
 * this chat shows the restored transcript at once (null: a code-only
 * restore keeps it); another chat (a fork) is opened instead, so this is
 * null and the caller switches chats.
 */
export function sessionViewAfterRecovery<
	View extends {
		readonly agentSessionId?: string | null;
		readonly items: readonly SessionItem[];
		readonly turnStatus: SessionTurnStatus;
	},
>(
	current: View,
	recovered: {
		readonly id: string;
		readonly items: readonly SessionItem[] | null;
	},
): View | null {
	if (current.agentSessionId !== recovered.id) return null;
	if (!recovered.items) return current;
	return { ...current, items: recovered.items, turnStatus: "idle" };
}

/**
 * Whether a server view may replace the open chat while it shows a running turn.
 * A view from before the send landed must not erase the message just sent, so a
 * settled view counts only when it carries that same message (by id). An idle
 * view means the turn was stopped: it counts after the user pressed Stop, or when
 * the server already holds the message and says nothing is running.
 */
export function sessionViewShouldReplaceOpenTurn(input: {
	readonly currentStatus: SessionTurnStatus;
	readonly nextStatus: SessionTurnStatus;
	readonly currentItems: readonly SessionItem[];
	readonly nextItems: readonly SessionItem[];
	readonly stopRequested?: boolean;
}): boolean {
	if (input.currentStatus !== "running") return true;
	if (input.nextStatus === "running") return true;
	if (input.nextStatus === "idle" && input.stopRequested) return true;
	const currentUser = lastUserMessage(input.currentItems);
	// Nothing was sent from here; the server's state is the only truth.
	if (!currentUser) return true;
	// The view must hold the message just sent, wherever it sits: a Y² wake note
	// or a later queued message can come after it, and judging by the last user
	// message alone refused every settled view, leaving the chat "running"
	// until a refresh.
	if (!sendWasQueued(input.nextItems, currentUser.id)) return false;
	if (input.nextStatus === "idle") return true;
	return turnSettledAfterUser(input.nextItems, currentUser.id);
}

/** Whether the items after this message answer it. */
export function turnSettledAfterUser(
	items: readonly SessionItem[],
	userId: SessionItemId,
): boolean {
	let lastUser = -1;
	for (let index = 0; index < items.length; index += 1) {
		const item = items[index];
		if (item?.kind === "userMessage" && item.id === userId) lastUser = index;
	}
	if (lastUser < 0) return false;
	return items
		.slice(lastUser + 1)
		.some(
			(item) =>
				item.kind === "agentMessage" ||
				item.kind === "error" ||
				(item.kind === "modelSwitch" && item.state === "awaitingApproval"),
		);
}

/**
 * Takes back a send the server never accepted: its message leaves the
 * transcript and the turn returns to where it was before the send.
 */
export function sessionWithoutFailedSend<
	T extends {
		readonly items: readonly SessionItem[];
		readonly turnStatus: SessionTurnStatus;
	},
>(session: T, messageId: string, previousStatus: SessionTurnStatus): T {
	if (!sendWasQueued(session.items, messageId)) return session;
	return {
		...session,
		items: session.items.filter((item) => item.id !== messageId),
		turnStatus:
			session.turnStatus === "running" ? previousStatus : session.turnStatus,
	};
}

export function sessionUsesFollowUpLayout(input: {
	readonly items: readonly SessionItem[];
	readonly turnStatus: SessionTurnStatus;
	readonly listedTitle?: string;
}): boolean {
	return (
		Boolean(lastUserMessageText(input.items)) ||
		input.turnStatus === "running" ||
		Boolean(input.listedTitle && input.listedTitle !== "New session")
	);
}

export function sessionTitleFromItems(items: readonly SessionItem[]): string {
	return sessionTitleFromText(lastUserMessageText(items) ?? "");
}

/**
 * The open chat's header: the title the sidebar lists (set from the first
 * message), so both name the chat the same way; until the list has one, the
 * title from the latest message.
 */
export function chatHeaderTitle(
	listedTitle: string | undefined,
	fromItems: string,
): string {
	return listedTitle?.trim() && listedTitle !== "New session"
		? listedTitle
		: fromItems;
}

/** A chat's title from its first message: the first line, shortened. */
/** A chat's title until its first message names it. */
export const UNTITLED_SESSION_TITLE = "New session";

export function sessionTitleFromText(text: string): string {
	if (!text) return UNTITLED_SESSION_TITLE;
	if (isEnvironmentSetupPrompt(text)) return ENVIRONMENT_SETUP_TITLE;
	const line = text.trim().split("\n")[0]?.trim() ?? "";
	if (!line) return UNTITLED_SESSION_TITLE;
	return line.length > 48 ? `${line.slice(0, 47)}…` : line;
}

/**
 * Public items with the messages still waiting for delivery after them, in
 * send order. A message the transcript already holds is no longer waiting.
 */
export function withQueuedUserMessages(
	items: readonly SessionItem[],
	queued: readonly UserMessageItem[],
): SessionItem[] {
	const present = new Set(items.map((item) => item.id));
	return [
		...items,
		...queued
			.filter((item) => !present.has(item.id))
			.map((item) => ({ ...item, queued: true as const })),
	];
}

/**
 * The live stream's snapshot holds the chat's turns, never the waiting
 * messages (those live in the server's queue and come with the poll). It
 * replaces the shown items, so the waiting ones shown are carried over until
 * a snapshot holds them as sent; otherwise a message sent mid-turn vanished
 * at the next tool call and came back only when the turn ended.
 */
export function itemsWithProgress(
	current: readonly SessionItem[],
	snapshot: readonly SessionItem[],
): SessionItem[] {
	const waiting = current.filter(
		(item): item is UserMessageItem =>
			item.kind === "userMessage" && item.queued === true,
	);
	return waiting.length
		? withQueuedUserMessages(snapshot, waiting)
		: [...snapshot];
}

/** The chat's message waiting for the project's environment, if any. */
export function heldForSetupMessage(
	items: readonly SessionItem[],
): UserMessageItem | null {
	for (const item of items)
		if (item.kind === "userMessage" && item.queued && item.heldForSetup)
			return item;
	return null;
}

/** The message reached its turn: the transcript holds it as sent, no longer waiting. */
export function messageDelivered(
	items: readonly SessionItem[],
	messageId: string,
): boolean {
	return items.some(
		(item) =>
			item.kind === "userMessage" && item.id === messageId && !item.queued,
	);
}

/**
 * A read taken while a released held message moves from the chat's waiting
 * row into its turn's transcript has it nowhere. The message stays shown as
 * it was until a read holds it again, so it neither blinks out nor shows twice.
 */
export function itemsKeepingMessageInFlight(
	current: readonly SessionItem[],
	next: readonly SessionItem[],
	messageId: string,
): readonly SessionItem[] {
	if (next.some((item) => item.id === messageId)) return next;
	const shown = current.find(
		(item) =>
			item.kind === "userMessage" && item.id === messageId && item.queued,
	);
	return shown ? [...next, shown] : next;
}

/**
 * A message this page sent, until it is safely in the chat's views. The page
 * keeps one per send (by the send's own id): a server view read before the
 * server stored the message, a stale view delivered after a newer one, or one
 * built while a wake-up turn runs, must never take the message off the screen.
 */
export type SendRecord = {
	readonly id: string;
	readonly text: string;
	readonly sentAt: number;
	/** When a view first held it; it is kept a little longer against stale views. */
	readonly confirmedAt?: number;
	/** Its computer said it has the message, though no view holds it yet: sent, never "Sending…" or not started. */
	readonly accepted?: true;
	/** It is being sent until the server has it (persistent-send.ts): shown as "Sending…" however long that takes. */
	readonly waiting?: true;
};

/** The records while a message waits for the connection, or no longer does. */
export function sendsWaiting(
	sends: readonly SendRecord[],
	messageId: string,
	waiting: boolean,
	now: number,
): SendRecord[] {
	return sends.map((send) => {
		if (send.id !== messageId || Boolean(send.waiting) === waiting) return send;
		if (waiting) return { ...send, waiting: true as const };
		// The time its views get to hold it starts now.
		const { waiting: _waiting, ...rest } = send;
		return { ...rest, sentAt: now };
	});
}

/** The records once a computer said it has the message. */
export function sendsAccepted(
	sends: readonly SendRecord[],
	messageId: string,
): SendRecord[] {
	return sends.map((send) =>
		send.id === messageId ? { ...send, accepted: true as const } : send,
	);
}

/** A message without the marks of a send nothing has answered for. */
export function withoutSendingMarks(item: UserMessageItem): UserMessageItem {
	const { sending: _sending, sendStalled: _stalled, ...sent } = item;
	return sent;
}

/** An unconfirmed send shows a subtle "Sending…" after this long (the send confirmer reads again: send-confirmer.ts). */
export const SENDING_AFTER_MS = 2_000;
/** An unconfirmed send is reported as not started after this long (a start takes seconds). */
export const SEND_STALLED_AFTER_MS = 30_000;
/** A send no view ever held is shown this long (the person's own words are never dropped quietly). */
export const UNCONFIRMED_SEND_GRACE_MS = 5 * 60_000;
/** A confirmed send is still protected from a stale view this long. */
export const CONFIRMED_SEND_HOLD_MS = 30_000;

/** Records a send the page just added to `items` (by id). */
export function itemsWithSendRegistered(
	sends: readonly SendRecord[],
	items: readonly SessionItem[],
	messageId: string,
	now: number,
): { sends: SendRecord[]; items: readonly SessionItem[] } {
	const item = items.find(
		(candidate): candidate is UserMessageItem =>
			candidate.kind === "userMessage" && candidate.id === messageId,
	);
	if (!item) return { sends: [...sends], items };
	return {
		sends: [
			...sends.filter((send) => send.id !== messageId),
			{ id: messageId, text: item.text, sentAt: now },
		],
		items,
	};
}

function holdsSend(items: readonly SessionItem[], send: SendRecord) {
	// By the send's own client id only. The same words sent again ("yes",
	// "continue") are a different message: matching by text took an earlier
	// copy for the new one and let the new one blink out.
	return items.some(
		(item) => item.kind === "userMessage" && item.id === send.id,
	);
}

/**
 * Whether a message shown as sent is still unanswered and `items` (what a
 * server or store holds) lacks it: they are from before the send, so they
 * cannot tell how its turn went.
 */
export function sendUnanswered(
	shown: readonly SessionItem[],
	items: readonly SessionItem[],
	sends: readonly SendRecord[],
	now: number = Date.now(),
): boolean {
	return sends.some(
		(send) =>
			send.confirmedAt === undefined &&
			(send.waiting === true ||
				now - send.sentAt <= UNCONFIRMED_SEND_GRACE_MS) &&
			holdsSend(shown, send) &&
			!holdsSend(items, send),
	);
}

/** The sends still kept on screen when a view lacks them. */
export function sendsStillHeld(
	sends: readonly SendRecord[],
	now: number,
): SendRecord[] {
	return sends.filter((send) =>
		send.confirmedAt === undefined
			? send.waiting === true || now - send.sentAt <= UNCONFIRMED_SEND_GRACE_MS
			: now - send.confirmedAt <= CONFIRMED_SEND_HOLD_MS,
	);
}

/**
 * The records after a server view arrived (pass the items the server sent,
 * never the items shown, which include kept sends): sends it holds become
 * confirmed, and old ones (never held for the whole grace, or confirmed long
 * ago) are forgotten.
 */
export function sendsAfterView(
	sends: readonly SendRecord[],
	items: readonly SessionItem[],
	now: number,
): SendRecord[] {
	return sendsStillHeld(
		sends.map((send) =>
			send.confirmedAt === undefined && holdsSend(items, send)
				? { ...send, confirmedAt: now }
				: send,
		),
		now,
	);
}

/**
 * A server view with every message the page sent put back that it does not
 * hold yet, in the order they were sent (before any later send the view
 * already holds). A message the person's send removed (failed, or taken out
 * by hand) is not in `current` and is never brought back. One unconfirmed
 * for SENDING_AFTER_MS shows as `sending`. The view itself when nothing is
 * missing.
 */
export function itemsKeepingSends(
	current: readonly SessionItem[],
	next: readonly SessionItem[],
	sends: readonly SendRecord[],
	now: number = Date.now(),
): readonly SessionItem[] {
	const live = sendsStillHeld(sends, now).sort((a, b) => a.sentAt - b.sentAt);
	let result: SessionItem[] | null = null;
	for (const [index, send] of live.entries()) {
		const working: SessionItem[] = result ?? [...next];
		if (holdsSend(working, send)) continue;
		const shown = current.find(
			(item) => item.kind === "userMessage" && item.id === send.id,
		);
		if (!shown || shown.kind !== "userMessage") continue;
		const item: SessionItem = send.accepted
			? withoutSendingMarks(shown)
			: send.confirmedAt === undefined && now - send.sentAt >= SENDING_AFTER_MS
				? !send.waiting && now - send.sentAt >= SEND_STALLED_AFTER_MS
					? { ...shown, sending: true, sendStalled: true }
					: { ...shown, sending: true }
				: shown;
		// Before any send made after this one that the view already holds.
		const later = new Set(live.slice(index + 1).map((other) => other.id));
		const at = working.findIndex(
			(candidate: SessionItem) =>
				candidate.kind === "userMessage" && later.has(candidate.id),
		);
		if (at < 0) working.push(item);
		else working.splice(at, 0, item);
		result = working;
	}
	return result ?? next;
}

/**
 * The messages the page added itself that the chat's view does not hold yet.
 * The same list when the view holds none of them: a new list each time would
 * make the page draw again for nothing.
 */
export function sendsNotInView(
	shown: SessionItem[],
	view: readonly SessionItem[],
): SessionItem[] {
	const left = shown.filter(
		(item) =>
			item.kind !== "userMessage" ||
			!view.some(
				(existing) =>
					existing.kind === "userMessage" && existing.id === item.id,
			),
	);
	return left.length === shown.length ? shown : left;
}

/**
 * Whether a server view is an older state of the chat than the page shows:
 * its newest item is one the page already has behind newer server items. A
 * view read before a turn settled, delivered after the settled one, must not
 * put the old status or items back. Waiting (queued) messages, which are
 * listed last, and the page's own unconfirmed sends are not part of the
 * comparison. A view with nothing in common (a new chat, a rewrite) is not
 * behind. The transcript's own item ids are the counter.
 */
export function viewIsBehind(
	current: readonly SessionItem[],
	next: readonly SessionItem[],
	sends: readonly SendRecord[],
): boolean {
	const own = new Set(
		sends.filter((send) => send.confirmedAt === undefined).map((s) => s.id),
	);
	const confirmed = (items: readonly SessionItem[]) =>
		items.filter(
			(item) =>
				!(item.kind === "userMessage" && (item.queued || own.has(item.id))),
		);
	const shown = confirmed(current);
	const received = confirmed(next);
	const newest = received.at(-1);
	if (!newest || shown.length === 0) return false;
	const at = shown.findIndex((item) => item.id === newest.id);
	return at >= 0 && at < shown.length - 1;
}

/**
 * The browser's copy of a send made during a run, shown waiting until
 * delivered. On its way to a computer's own queue it has no buttons: nothing
 * could act on them before that queue has it.
 */
export function markedQueuedSend(
	items: readonly SessionItem[],
	messageId: string,
	toComputer = false,
): SessionItem[] {
	return items.map((item) =>
		item.kind === "userMessage" && item.id === messageId
			? {
					...item,
					queued: true as const,
					...(toComputer
						? { onComputer: true as const, changeable: false }
						: {}),
				}
			: item,
	);
}

/**
 * Whether a message waits in a computer's own queue: a turn starts there by
 * itself as soon as the last one has ended (also after a Stop), so the page
 * keeps reading the chat though nothing seems to run.
 */
export function waitsOnComputer(items: readonly SessionItem[]) {
	return items.some(
		(item) =>
			item.kind === "userMessage" &&
			item.queued === true &&
			item.onComputer === true,
	);
}

export function isQueuedUserMessage(
	item: SessionItem,
): item is UserMessageItem & { readonly queued: true } {
	return item.kind === "userMessage" && item.queued === true;
}

export function visibleSessionItems(
	serverItems: readonly SessionItem[],
	optimisticItems: readonly SessionItem[],
): SessionItem[] {
	if (optimisticItems.length === 0) return [...serverItems];
	return [
		...serverItems,
		...optimisticItems.filter(
			(item) =>
				item.kind !== "userMessage" ||
				!serverItems.some(
					(existing) =>
						existing.kind === "userMessage" && existing.id === item.id,
				),
		),
	];
}

export function compactTimelineItems(
	items: readonly SessionItem[],
): SessionItem[] {
	const presented: SessionItem[] = [];
	for (const item of normalizeRuntimeUserMessages(items)) {
		if (item.kind === "reasoning" && item.step) continue;
		if (item.kind === "userMessage" && isWorkspacePreamble(item.text)) {
			continue;
		}
		if (item.kind === "commandExecution") {
			presented.push(...presentCommandExecution(item));
			continue;
		}
		presented.push(item);
	}
	return presented;
}

function isWorkspacePreamble(text: string): boolean {
	return text.startsWith("You are in a ytimesy workspace VM.");
}

export function showTurnWorking(
	items: readonly SessionItem[],
	turnStatus: SessionTurnStatus,
): boolean {
	if (turnStatus !== "running") return false;
	if (liveStepOf(items)) return true;
	const last = compactTimelineItems(items).at(-1);
	if (last == null || last.kind === "userMessage") return true;
	if (
		last.kind === "agentMessage" ||
		last.kind === "error" ||
		last.kind === "memorySave"
	)
		return false;
	if (last.kind === "reasoning") return false;
	// It shows its own "Saving changes…" line.
	if (last.kind === "notice" && (last.savingChanges || last.startingMachine))
		return false;
	if (last.kind === "commandExecution" && last.status === "inProgress") {
		return false;
	}
	if (last.kind === "fileChange" && last.status === "inProgress") {
		return false;
	}
	if (last.kind === "dynamicToolCall" && last.status === "inProgress") {
		return false;
	}
	if (last.kind === "mcpToolCall" && last.status === "inProgress") {
		return false;
	}
	return true;
}

function presentCommandExecution(item: CommandExecutionItem): SessionItem[] {
	const writes = fileChangesFromShellCommand(item.command);
	if (writes.length === 0) return [item];
	const remainder = remainingShellCommandAfterWrites(item.command, writes);
	const files: FileChangeItem = {
		kind: "fileChange",
		id: remainder ? SessionItemId(`${item.id}:files`) : item.id,
		status: item.status,
		changes: writes,
	};
	if (!remainder) return [files];
	return [files, { ...item, command: remainder }];
}

/** A chat continued from a local agent session, before the user's first message in it. */
export function continuedChatAwaitsMessage(items: readonly SessionItem[]) {
	return (
		items.some((item) => item.kind === "handoff") &&
		!items.some((item) => item.kind === "userMessage")
	);
}
