import { createHash, randomUUID } from "node:crypto";
import { detectMediaType } from "@ai-sdk/provider-utils";
import { type ToolSet, tool } from "ai";
import { Effect } from "effect";
import { z } from "zod";
import {
	agentRequestText,
	decideAgentSend,
	exchangeOfTurn,
} from "#/domain/agent-exchange";
import type { AgentProviderId } from "#/domain/agent-provider";
import {
	CANVAS_HTML_LIMIT,
	type CanvasToolResult,
	canvasConfirmation,
	canvasTitle,
	SHOW_CANVAS_TOOL,
} from "#/domain/canvas";
import {
	canvasHasImages,
	canvasOutline,
	canvasOutlinePage,
	canvasSizeKb,
	canvasSourcePage,
} from "#/domain/canvas-text";
import { parseLocalRouteId } from "#/domain/local-route";
import { type MachineChange, machineChangeText } from "#/domain/machine-size";
import {
	attachmentSizeLabel,
	isViewableImage,
	type MessageAttachment,
} from "#/domain/message-attachment";
import { harnessForModelId } from "#/domain/model-harness";
import { wakeMessageId } from "#/domain/pull-request-wake";
import type { SessionItem } from "#/domain/session-item";
import {
	isPrimarySuperAgent,
	type SuperAgent,
	superAgentLabel,
	superAgentsOverview,
} from "#/domain/super-agents";
import { threadOutcomeLines } from "#/domain/thread-outcome";
import { TurnBoxPortForbidden } from "#/domain/turn-box-protocol";
import {
	archiveSummaryLine,
	decideSettledThread,
	HOUR_MS,
	REUSE_CANDIDATE_LIMIT,
	type ReuseThread,
	reuseCandidates,
	SETTLED_ARCHIVE_BATCH_LIMIT,
	SETTLED_LIST_LIMIT,
	type SettledDecision,
	type SettledFacts,
	settledFactsFor,
	settledPolicy,
} from "#/domain/y-settled-threads";
import {
	archiveSettledInput,
	archiveThreadInput,
	messageAgentInput,
	messageThreadInput,
	readCanvasInput,
	retryThreadInput,
	reuseCandidatesInput,
	type SendDelivery,
	showCanvasInput,
	startThreadInput,
	stopThreadInput,
	threadsOverview,
	threadTimesText,
	Y_SQUARED_AGENTS_DESCRIPTION,
	Y_SQUARED_AGENTS_TOOL,
	Y_SQUARED_ARCHIVE_SETTLED_DESCRIPTION,
	Y_SQUARED_ARCHIVE_SETTLED_TOOL,
	Y_SQUARED_ARCHIVE_THREAD_DESCRIPTION,
	Y_SQUARED_ARCHIVE_THREAD_TOOL,
	Y_SQUARED_MAX_STARTS_PER_TURN,
	Y_SQUARED_MESSAGE_AGENT_DESCRIPTION,
	Y_SQUARED_MESSAGE_AGENT_TOOL,
	Y_SQUARED_MESSAGE_THREAD_DESCRIPTION,
	Y_SQUARED_MESSAGE_THREAD_TOOL,
	Y_SQUARED_READ_CANVAS_DESCRIPTION,
	Y_SQUARED_READ_CANVAS_TOOL,
	Y_SQUARED_RETRY_THREAD_DESCRIPTION,
	Y_SQUARED_RETRY_THREAD_TOOL,
	Y_SQUARED_REUSE_CANDIDATES_DESCRIPTION,
	Y_SQUARED_REUSE_CANDIDATES_TOOL,
	Y_SQUARED_SETTLED_THREADS_DESCRIPTION,
	Y_SQUARED_SETTLED_THREADS_TOOL,
	Y_SQUARED_SHOW_CANVAS_DESCRIPTION,
	Y_SQUARED_START_THREAD_DESCRIPTION,
	Y_SQUARED_START_THREAD_TOOL,
	Y_SQUARED_STOP_THREAD_DESCRIPTION,
	Y_SQUARED_STOP_THREAD_TOOL,
	Y_SQUARED_THREAD_DESCRIPTION,
	Y_SQUARED_THREAD_LIMIT,
	Y_SQUARED_THREAD_TOOL,
	Y_SQUARED_THREADS_TOOL,
} from "#/domain/y-squared";
import type { AgentMessageDeps } from "./agent-messages";

/** What an unnamed primary is called to another agent. */
const FIRST_AGENT = "the project's first Super agent";
const agentLabel = (agent: SuperAgent) => superAgentLabel(agent, FIRST_AGENT);

import {
	type CrewRow,
	type CrewState,
	crewDigest,
	crewTitle,
	metadataOnlyCrewRow,
} from "#/domain/y-squared-crew";
import { guardAgainstResend } from "#/domain/y-squared-duplicate";
import {
	findAttachment,
	viewImageInput,
	Y_SQUARED_IMAGE_BYTES,
	Y_SQUARED_IMAGE_MARK,
	Y_SQUARED_VIEW_IMAGE_DESCRIPTION,
	Y_SQUARED_VIEW_IMAGE_TOOL,
} from "#/domain/y-squared-images";
import {
	computerThreadRefusal,
	type ThreadPlace,
	Y_SQUARED_COMPUTER_NOTE,
} from "#/domain/y-squared-local";
import {
	canonicalReasoning,
	checkThreadModelSettings,
	listModelsInput,
	modelListText,
	resolveThreadModel,
	setThreadModelInput,
	THREAD_MODEL_LINE,
	type ThreadModel,
	type ThreadModelChoices,
	Y_SQUARED_LIST_MODELS_DESCRIPTION,
	Y_SQUARED_LIST_MODELS_TOOL,
	Y_SQUARED_MODEL_CHOICE_OFF,
	Y_SQUARED_SET_THREAD_MODEL_DESCRIPTION,
	Y_SQUARED_SET_THREAD_MODEL_TOOL,
} from "#/domain/y-squared-models";
import {
	describeSpec,
	formatLocal,
	scheduleInput,
	scheduleLines,
	Y_SQUARED_SCHEDULE_DESCRIPTION,
	Y_SQUARED_SCHEDULE_TOOL,
} from "#/domain/y-squared-proactive";
import {
	agentSessionMetadataForOwner,
	listSidebarAgentSessions,
} from "../adapters/agent-sessions";
import {
	CANVAS_FEEDBACK_LIMIT,
	latestCanvasForOwner,
} from "../adapters/canvas-read";
import { downloadMessageAttachment } from "../adapters/checkpoints/storage";
import type { ThreadModelChange } from "../adapters/thread-model";
import { threadOutcomeForOwner } from "../adapters/thread-outcome";
import type {
	SettledDecisionLog,
	ThreadExtra,
} from "../adapters/y-settled-facts";
import {
	type YSquaredCrewClient,
	ySquaredCrewFor,
} from "../adapters/y-squared-crew-client";
import {
	sendComposerMessage,
	stopTurnKeepingQueue,
} from "./queued-user-messages";
import type { changeThreadMachine } from "./thread-machine-change";
import type { WorkspaceMachines } from "./workspace-machines";

export type YSquaredToolDeps = Deps;
type Deps = {
	readonly list: typeof listSidebarAgentSessions;
	/** The project's cloud Super agents, the primary first (src/domain/super-agents.ts). */
	readonly superAgents?: (
		userId: string,
		projectId: string,
	) => Promise<readonly SuperAgent[]>;
	/**
	 * A request (already wrapped) into another Super agent's chat, checked and
	 * counted where the database is (agent-messages.ts); returns what the
	 * tool says.
	 */
	readonly messageAgent?: (input: {
		readonly machines?: WorkspaceMachines;
		readonly userId: string;
		readonly projectId: string;
		readonly fromId: string;
		readonly toId: string;
		readonly text: string;
		readonly exchangeId: string;
		readonly hop: number;
		readonly idempotencyKey: string;
	}) => Promise<string>;
	/** Records that this Super agent started the thread: its wakes go to it. */
	readonly claimThread?: (
		userId: string,
		threadId: string,
		agentId: string,
	) => Promise<void>;
	/** The project's crew (one Durable Object request); null where there is none (local development). */
	readonly crew: (projectId: string) => YSquaredCrewClient | null;
	readonly now: () => number;
	/** One chat's row without its transcript (metadata only). */
	readonly metadata: typeof agentSessionMetadataForOwner;
	/** What a thread's final turn produced (its reply, questions, plan, canvases): two small reads, only when Y² asks. */
	readonly outcome: typeof threadOutcomeForOwner;
	/**
	 * Which of these chats are local for privacy (on a computer, or once ran a
	 * turn there). Y² is a cloud model, so it sees only their title and state.
	 */
	readonly localChats: (
		userId: string,
		ids: readonly string[],
	) => Promise<ReadonlySet<string>>;
	/** Where a chat runs (null when it is not this user's): decides what a computer-placed Y² may send to. */
	readonly placeOf: (
		userId: string,
		sessionId: string,
	) => Promise<ThreadPlace | null>;
	/** Whether this chat is one of the project's Y²s (never a thread to read or send to). */
	readonly isYSquared: (userId: string, sessionId: string) => Promise<boolean>;
	/** Which of these chats run on this computer: a computer's Y² manages only those. */
	readonly deviceChats: (
		userId: string,
		deviceId: string,
		ids: readonly string[],
	) => Promise<ReadonlySet<string>>;
	/** One canvas of a thread, latest revision, read whole (one item by id): only when Y² reads or shows it. */
	readonly canvas: typeof latestCanvasForOwner;
	/** One attachment's base64 bytes (checks the owner). */
	readonly download: typeof downloadMessageAttachment;
	/** The person's own send path: queues behind a running turn, else starts a turn (admission applies). */
	readonly send: (
		machines: WorkspaceMachines,
		scope: Parameters<typeof sendComposerMessage>[1],
		/** Marked as the Super agent's where it is sent, never by the tool. */
		message: Omit<
			Parameters<typeof sendComposerMessage>[2],
			"sentBy" | "onWaiting"
		>,
	) => Promise<{
		readonly turnStatus: string;
		/** What became of the message; absent from an older edge or app. */
		readonly delivery?: SendDelivery;
		readonly failed?: string;
		/** The chat the message went to (a new thread's id); absent from an older edge. */
		readonly sessionId?: string | null;
	}>;
	/** Whether a pull request is still open: true open, false merged or closed, null unknown. */
	readonly prOpen: (
		userId: string,
		projectId: string,
		url: string,
	) => Promise<boolean | null>;
	/** Archives a root chat (stops its turn, keeps everything; Settings > Archived restores it). */
	readonly archive: (userId: string, sessionId: string) => Promise<void>;
	/** Facts beyond the sidebar row for the given threads (one read): last message, unpushed work, pull request, workspace. */
	readonly threadExtras: (
		userId: string,
		projectId: string,
		ids: readonly string[],
	) => Promise<readonly ThreadExtra[]>;
	/** Records keep/archive decisions (bookkeeping: a failure never blocks the archive). */
	readonly logDecisions: (
		userId: string,
		projectId: string,
		rows: readonly SettledDecisionLog[],
	) => Promise<void>;
	/** Hours a settled thread must be idle before landed work is archived (default 24). */
	readonly settledIdleHours?: () => number | null;
	/** The models this person can run now, and whether Y² may choose (one read per call). */
	readonly models: (
		userId: string,
		projectId: string,
		/** A computer-placed Y² chooses among that computer's models only. */
		computerDeviceId?: string,
	) => Promise<ThreadModelChoices>;
	/** Points a thread at another model from its next turn (one statement). */
	readonly setModel: (change: ThreadModelChange) => Promise<{
		readonly found: boolean;
		readonly lineWritten: boolean;
		readonly running?: boolean;
	}>;
	/** Gives a root thread's machine another size now, and says what it did (thread-machine-change.ts). */
	readonly changeMachine?: (
		machines: WorkspaceMachines,
		thread: Parameters<typeof changeThreadMachine>[1],
		size: "small" | "medium" | "large",
	) => Promise<MachineChange>;
	/** The Stop button's path. */
	readonly stop: (
		machines: WorkspaceMachines,
		...args: Parameters<typeof stopTurnKeepingQueue> extends [
			unknown,
			...infer Rest,
		]
			? Rest
			: never
	) => Promise<{ readonly turnStatus: string }>;
};

// Bound at call time, so a module that imports this file never reads them early.
const defaultDeps: Deps = {
	list: (...args) => listSidebarAgentSessions(...args),
	superAgents: async (userId, projectId) =>
		(await import("../adapters/super-agents")).listSuperAgents(
			userId,
			projectId,
		),
	messageAgent: async ({ machines, ...input }) => {
		const { sendAgentRequest } = await import("./agent-messages");
		return sendAgentRequest(input, await agentMessageDeps(machines));
	},
	claimThread: async (userId, threadId, agentId) =>
		(await import("../adapters/super-agents")).setThreadSuperAgent(
			userId,
			threadId,
			agentId,
		),
	crew: (projectId) => ySquaredCrewFor(projectId),
	now: () => Date.now(),
	download: (...args) => downloadMessageAttachment(...args),
	metadata: (...args) => agentSessionMetadataForOwner(...args),
	localChats: async (userId, ids) =>
		(await import("../adapters/local-devices")).localChatIds(userId, ids),
	isYSquared: async (userId, sessionId) =>
		(await import("../adapters/y-mode")).isYSquaredSession(userId, sessionId),
	deviceChats: async (userId, deviceId, ids) =>
		(await import("../adapters/local-devices")).deviceChatIds(
			userId,
			deviceId,
			ids,
		),
	outcome: (...args) => threadOutcomeForOwner(...args),
	canvas: (...args) => latestCanvasForOwner(...args),
	send: async (machines, scope, input) => {
		let delivery: SendDelivery | undefined;
		// Claude Code on a computer reads the app's own queue only, never this
		// server's inbox: there a released message still waits for the turn's end.
		const readsInbox =
			parseLocalRouteId(input.modelId)?.provider !== "claude-code";
		const view = await Effect.runPromise(
			sendComposerMessage(machines, scope, {
				...input,
				onWaiting: (released) => {
					delivery = released && readsInbox ? "steered" : "queued";
				},
				// Said here, not by the tool: what a turn sends is never the person's.
				sentBy: "super-agent",
			}),
		);
		return {
			turnStatus: view.turnStatus,
			sessionId: view.agentSessionId,
			delivery:
				delivery ?? (view.turnStatus === "running" ? "started" : "queued"),
			...(view.connection.status === "failed"
				? { failed: view.connection.message }
				: {}),
		};
	},
	prOpen: async (userId, projectId, url) => {
		const { pullRequestIsOpen } = await import("./y-squared-pr-state");
		return pullRequestIsOpen({ userId, projectId, url });
	},
	placeOf: async (userId, sessionId) =>
		(await import("../adapters/local-devices")).chatPlacement(
			userId,
			sessionId,
		),
	models: async (userId, projectId, computerDeviceId) =>
		(await import("./y-squared-models")).ySquaredThreadModels(
			userId,
			projectId,
			computerDeviceId,
		),
	changeMachine: async (machines, thread, size) =>
		(await import("./thread-machine-change")).changeThreadMachine(
			() => machines,
			thread,
			size,
		),
	setModel: async (change) =>
		(await import("../adapters/thread-model")).setThreadModel(change),
	threadExtras: async (userId, projectId, ids) =>
		(await import("../adapters/y-settled-facts")).threadExtras(
			userId,
			projectId,
			ids,
		),
	logDecisions: async (userId, projectId, rows) =>
		(await import("../adapters/y-settled-facts")).logSettledDecisions(
			userId,
			projectId,
			rows,
		),
	settledIdleHours: () => {
		const hours = Number(process.env.YTIMESY_Y2_ARCHIVE_IDLE_HOURS);
		return Number.isFinite(hours) && hours > 0 ? hours : null;
	},
	archive: async (userId, sessionId) => {
		// Lazy: the archive service pulls in the machine and project services.
		const { archiveOwned } = await import("./archive");
		await archiveOwned(userId, "chat", sessionId);
	},
	stop: async (machines, scope) => {
		const view = await Effect.runPromise(stopTurnKeepingQueue(machines, scope));
		return { turnStatus: view.turnStatus };
	},
};

/** What request and reply between agents use in the product (agent-messages.ts). */
export async function agentMessageDeps(
	machines: WorkspaceMachines | undefined,
): Promise<AgentMessageDeps> {
	const [{ superAgentById }, sends] = await Promise.all([
		import("../adapters/super-agents"),
		import("../adapters/agent-exchange-sends"),
	]);
	return {
		metadata: async (userId, id) => {
			const chat = await agentSessionMetadataForOwner(userId, id);
			return chat
				? {
						id: chat.id,
						projectId: chat.projectId,
						title: chat.title,
						harness: chat.harness,
						listedModelId: chat.listedModelId,
						parentSessionId: chat.parentSessionId,
					}
				: null;
		},
		superAgent: superAgentById,
		sentTo: sends.agentSendsTo,
		recordSend: sends.recordAgentSend,
		send: async (scope, message) => {
			if (!machines)
				return {
					turnStatus: "failed",
					failed: "Agents cannot be reached from here.",
				};
			return defaultDeps.send(
				machines,
				{
					userId: scope.userId,
					projectId: scope.projectId,
					sessionId: scope.sessionId,
					harnessId: scope.harnessId as AgentProviderId,
					createNew: false,
				},
				message,
			);
		},
	};
}

/** The product's deps, for the edge's side of the `ySquared` port. */
export const ySquaredToolDefaultDeps = defaultDeps;

/**
 * What a computer's Y² hands its sends and stops: they go through its port
 * (the computer's own send path, or the edge for that computer), which never
 * uses workspace machines. Any use of it is a bug, so it throws.
 */
const COMPUTER_PORT_MACHINES = new Proxy({} as WorkspaceMachines, {
	get(_target, property) {
		if (property === "then") return undefined;
		throw new Error(
			`A computer's Super agent has no workspace machines (${String(property)}).`,
		);
	},
});

/** What Y² (a cloud model) is told about a thread that runs on the person's computer. */
export const LOCAL_THREAD_NOTE =
	"This thread runs on the person's computer: its messages, replies and files stay there. You see only its title and whether it is working. Ask the person, or message the thread, for more.";

type Sidebar = Awaited<ReturnType<typeof listSidebarAgentSessions>>[number];

/**
 * A thread the crew has not noted yet (started a moment ago, or queued behind
 * the budget): its own metadata row, so Y² can open it by the id
 * `start_thread` gave. Before, `thread` said "No such thread" until the
 * thread's first note reached the crew.
 */
function rowFromMetadata(chat: {
	readonly id: string;
	readonly title: string;
	readonly turnStatus: string;
	readonly createdAt: string;
	readonly updatedAt: string;
}): CrewRow {
	const updatedAt = Date.parse(chat.updatedAt) || 0;
	const state: CrewState =
		chat.turnStatus === "running"
			? "working"
			: chat.turnStatus === "failed"
				? "failed"
				: "finished";
	return {
		sessionId: chat.id,
		title: crewTitle(chat.title),
		state,
		waitingOn: null,
		prUrl: null,
		lastReply: null,
		lastRequest: null,
		updatedAt,
		createdAt: Date.parse(chat.createdAt) || 0,
		lastActiveAt: updatedAt,
		workingSince: state === "working" ? updatedAt : null,
	};
}

/** A sidebar row as a crew row: metadata only, no transcript. */
function rowFromSidebar(chat: Sidebar): CrewRow {
	const state: CrewState = chat.waitingOn
		? chat.waitingOn === "failed"
			? "failed"
			: "waiting"
		: chat.workingSince
			? "working"
			: "finished";
	return {
		sessionId: chat.id,
		title: chat.title,
		state,
		waitingOn: chat.waitingOn ?? null,
		prUrl: null,
		lastReply: null,
		lastRequest: null,
		updatedAt: Date.parse(chat.workingSince ?? chat.updatedAt ?? "") || 0,
		createdAt: 0,
		lastActiveAt: 0,
		workingSince:
			state === "working"
				? Date.parse(chat.workingSince ?? chat.updatedAt ?? "") || null
				: null,
	};
}

/**
 * Y²'s read tools (src/domain/y-squared.ts): every thread of its project,
 * and one thread's details. They read the project's crew (one Durable
 * Object request, no transcript): rows each thread's chat object pushed when
 * its turn started and settled. Y² has no machine.
 */
export function ySquaredTools(input: {
	readonly userId: string;
	readonly projectId: string;
	/** Y² itself, left out of what it reports. */
	readonly selfId: string;
	/** The turn's workspace machines: only passed on to the send and stop paths (Y² itself never gets a VM). */
	readonly machines?: WorkspaceMachines;
	/**
	 * Set for a computer's Y² (docs/desktop-known-limitations.md): it reads and
	 * manages only the threads on its own computer, in full, on that
	 * computer's models. It has its own crew (keyed by its chat id).
	 */
	readonly onComputer?: boolean;
	/** Y²'s own route, which the threads it starts and wakes inherit. */
	readonly modelId?: string | null;
	readonly harnessId?: AgentProviderId;
	/** The turn's id: keys the sends so a replayed step does not send twice. */
	readonly turnId?: string;
	/** Y²'s own items now (this turn's), to see which canvas revisions it already shows. */
	readonly items?: () => readonly SessionItem[];
	readonly deps?: Partial<Deps>;
}): ToolSet {
	const deps = { ...defaultDeps, ...input.deps };
	const computer = input.onComputer === true;
	/** The computer a computer-placed Y² runs on (its own row, one read). */
	let computerDevice: Promise<string | null> | undefined;
	const myComputer = () =>
		(computerDevice ??= deps
			.placeOf(input.userId, input.selfId)
			.then((place) => (place?.place === "device" ? place.deviceId : null))
			.catch(() => null));
	let starts = 0;
	/**
	 * The crew this Y² reads and wakes by: the project's for the cloud Y²; a
	 * computer's Y² has its own, keyed by its chat id (so a thread on that
	 * computer wakes it, and a cloud thread never does).
	 */
	const crewKey = computer ? input.selfId : input.projectId;
	/**
	 * The project's Super agents, read once per turn (none: a server without
	 * them, as before). An added one (rank above 0) lists the project's crew
	 * like the primary but has its own crew for its wakes, its schedules and
	 * its sends, keyed by its chat id like a computer's.
	 */
	let agentsRead: Promise<readonly SuperAgent[]> | undefined;
	const agents = () =>
		(agentsRead ??= (
			deps.superAgents?.(input.userId, input.projectId) ?? Promise.resolve([])
		).catch(() => []));
	const isAdded = async () =>
		!computer &&
		(await agents()).some(
			(agent) => agent.id === input.selfId && !isPrimarySuperAgent(agent),
		);
	const wakeKey = async () => ((await isAdded()) ? input.selfId : crewKey);
	/** A computer's Y² manages only threads on its own computer; false for the cloud Y². */
	const outsideDomain = async (chatId: string) => {
		if (!computer) return false;
		const mine = await myComputer();
		if (!mine) return true;
		const there = await deps.placeOf(input.userId, chatId).catch(() => null);
		return !(there?.place === "device" && there.deviceId === mine);
	};
	/** Another of the project's Y²s: not a thread. A failed read says no (the domain check still applies). */
	const isOtherYSquared = (chatId: string) =>
		deps.isYSquared(input.userId, chatId).catch(() => false);
	/** A root thread of this project (on this computer, for a computer's Y²) that is not a Y²: metadata only, no transcript. */
	const ownThread = async (id: string) => {
		if (id === input.selfId) return null;
		const chat = await deps.metadata(input.userId, id);
		if (
			!chat ||
			chat.projectId !== input.projectId ||
			chat.id === input.selfId ||
			chat.parentSessionId ||
			chat.agentRole ||
			(await isOtherYSquared(chat.id)) ||
			(await outsideDomain(chat.id))
		)
			return null;
		return chat;
	};
	const sendKey = (kind: string, ...parts: string[]) =>
		wakeMessageId(
			`y2-${kind}:${input.turnId ?? "no-turn"}:${createHash("sha256")
				.update(parts.join("\u0000"))
				.digest("hex")}`,
		);
	/** Tells the crew Y² is about to send (before it does), so that thread's start is not taken for the person's. */
	const markSent = async (sessionId: string | null) => {
		// An added agent marks its own crew too: a thread it started reports
		// there; one it messages may still report to the project's.
		const keys = new Set([crewKey, await wakeKey()]);
		for (const key of keys)
			await deps
				.crew(key)
				?.noteY2Sent?.(sessionId)
				.catch(() => undefined);
	};
	/** The user-message attachments of THIS chat only. */
	const ownAttachments = (): MessageAttachment[] =>
		(input.items?.() ?? []).flatMap((item) =>
			item.kind === "userMessage" ? (item.attachments ?? []) : [],
		);
	const unknownAttachment = (ref: string) =>
		`No attachment "${ref}" in this chat. Attachments: ${
			ownAttachments()
				.map((a) => a.name)
				.join(", ") || "none"
		}.`;
	/** Files of this chat to pass on with a message (the target chat stores its own copy). */
	const forwarded = async (refs: readonly string[] | undefined) => {
		if (!refs?.length) return { files: undefined };
		const own = ownAttachments();
		const found = new Map<string, MessageAttachment>();
		for (const ref of refs) {
			const attachment = findAttachment(own, ref);
			if (!attachment) return { error: unknownAttachment(ref) };
			found.set(attachment.id, attachment);
		}
		const files = await Promise.all(
			[...found.values()].map(async (a) => ({
				name: a.name,
				mediaType: a.mediaType,
				base64: await deps.download(input.userId, input.selfId, a.id),
			})),
		);
		return { files };
	};
	/** A thread's own route: its recorded model decides its harness (a change of model may cross runtimes). */
	const routeOf = (chat: {
		listedModelId: string | null;
		harness: AgentProviderId;
	}) => ({
		modelId: chat.listedModelId ?? input.modelId ?? "",
		harnessId:
			(chat.listedModelId && harnessForModelId(chat.listedModelId)) ||
			chat.harness,
	});
	/** The send settings a chosen model and its optional reasoning / speed make. */
	const modelSettings = (
		model: ThreadModel,
		settings: { reasoning?: string; speed?: string },
	) => ({
		modelId: model.id,
		...(settings.reasoning
			? { variant: canonicalReasoning(model, settings.reasoning) }
			: {}),
		...(settings.speed
			? model.harness === "codex"
				? { fast: true }
				: { speed: settings.speed.trim().toLowerCase() as "fast" | "ultrafast" }
			: {}),
	});
	/** A requested model checked against what the person can run now; an error says what is valid. */
	const pickModel = async (
		request: string,
		settings: { reasoning?: string; speed?: string },
	): Promise<{ model: ThreadModel } | { error: string }> => {
		const choices = await deps.models(
			input.userId,
			input.projectId,
			computer ? ((await myComputer()) ?? undefined) : undefined,
		);
		if (!choices.enabled) return { error: Y_SQUARED_MODEL_CHOICE_OFF };
		if (!choices.models.length && choices.noneReason)
			return { error: choices.noneReason };
		const picked = resolveThreadModel(request, choices.models);
		if (!picked.ok) return { error: picked.error };
		const invalid = checkThreadModelSettings(picked.model, settings);
		return invalid ? { error: invalid } : { model: picked.model };
	};
	/**
	 * The model a computer's Y² gives a new thread when it names none: its own
	 * when the computer runs it now, else the first the computer can run.
	 */
	const computerDefaultModel = async (): Promise<
		{ model: ThreadModel } | { error: string }
	> => {
		const choices = await deps.models(
			input.userId,
			input.projectId,
			(await myComputer()) ?? undefined,
		);
		const usable = choices.models.filter((model) => model.usable);
		const model =
			usable.find((entry) => entry.id === input.modelId) ?? usable[0];
		if (model) return { model };
		return {
			error:
				choices.noneReason ??
				`no model this computer offers can run now (${choices.models
					.map(
						(entry) => `${entry.label}: ${entry.unavailable ?? "unavailable"}`,
					)
					.join("; ")}).`,
		};
	};
	/** Why a computer-placed Y² may not send to this thread (null: it may, or Y² is in the cloud). */
	const computerRefusal = async (chat: {
		id: string;
		listedModelId: string | null;
	}) => {
		if (!computer) return null;
		const mine = await myComputer();
		// Its computer is gone (removed): nothing may be sent.
		if (mine === null) return computerThreadRefusal("", null);
		const place = await deps.placeOf(input.userId, chat.id).catch(() => null);
		const refused = computerThreadRefusal(mine, place);
		if (refused) return refused;
		// A thread on the computer runs a local model; anything else would send
		// this computer's work to a cloud model.
		return chat.listedModelId && !parseLocalRouteId(chat.listedModelId)
			? "Not done: that thread is not on one of this computer's models."
			: null;
	};
	/** A refusal by the edge says why in the result, instead of failing the tool call. */
	const refusalAsFailure = (
		sending: ReturnType<Deps["send"]>,
	): ReturnType<Deps["send"]> =>
		sending.catch((error: unknown) => {
			if (error instanceof TurnBoxPortForbidden)
				return { turnStatus: "failed", failed: error.message };
			throw error;
		});
	const noThread = "No such thread in this project.";
	const SIZE_IGNORED =
		" The machine size does not apply to a thread on this computer and was ignored.";
	const noMachines =
		"Not done: this turn of the Super agent was started without the machines its threads run on, so it cannot start or wake a thread. Ask the person to send the Super agent's message again.";
	/**
	 * The machines a send or stop is handed. A computer's Y² sends through its
	 * port (the computer's own send path, or the edge for it), which never uses
	 * them, so it needs none.
	 */
	const machines =
		input.machines ?? (computer ? COMPUTER_PORT_MACHINES : undefined);
	/**
	 * A computer's Y² sends only on a model the computer offers now: null when
	 * this one is, else why not (the real reason when it offers none).
	 */
	const computerModelRefusal = async (modelId: string) => {
		if (!computer) return null;
		const choices = await deps.models(
			input.userId,
			input.projectId,
			(await myComputer()) ?? undefined,
		);
		if (!choices.models.length)
			return choices.noneReason ?? "this computer offers no model now.";
		if (choices.models.some((model) => model.id === modelId && model.usable))
			return null;
		const usable = choices.models.filter((model) => model.usable);
		return `its model (${modelId || "none recorded"}) is not one this computer can run now. ${
			usable.length
				? `It can run: ${usable
						.slice(0, 12)
						.map((model) => `${model.label} (id ${model.id})`)
						.join(
							"; ",
						)}. Change the thread's model with set_thread_model, or tell the person.`
				: (choices.noneReason ?? "")
		}`;
	};
	const noCanvas = (thread: string, title: string) =>
		`"${thread}" has no canvas titled "${title}" (or its document is no longer stored). Call \`thread\` to see its canvases.`;
	const staleNote = (found: { revision: number; latestRevision: number }) =>
		found.latestRevision > found.revision
			? `(The thread's newest revision ${found.latestRevision} no longer has its document stored; this is revision ${found.revision}, the latest that does.)`
			: "";
	/** The project's root, unarchived chats: one metadata read. */
	const sidebar = async () => {
		// Never another Y²: each one reads its own threads only.
		const chats = (await deps.list(input.userId, input.projectId)).filter(
			(chat) => chat.chatRole !== "y2",
		);
		if (!computer) return chats;
		const mine = await myComputer();
		if (!mine) return [];
		const here = await deps
			.deviceChats(
				input.userId,
				mine,
				chats.map((chat) => chat.id),
			)
			.catch(() => new Set<string>());
		return chats.filter((chat) => here.has(chat.id));
	};
	/** Metadata of the project's threads: the cold start and where no crew exists. */
	const fromSidebar = (chats: Sidebar[]) =>
		chats
			.filter((chat) => chat.id !== input.selfId && !chat.unused)
			.slice(0, Y_SQUARED_THREAD_LIMIT)
			.map(rowFromSidebar);
	/** The crew's rows; an empty, never-filled crew is filled once from the sidebar. */
	const crewRows = async (): Promise<CrewRow[]> => {
		const rows = await crewRowsRaw();
		// On a computer Y² reads every thread in full (a cloud thread going to a
		// local model leaks nothing).
		if (computer) return rows;
		// A failed read hides the words of every thread rather than leak a local one.
		const local = await deps
			.localChats(
				input.userId,
				rows.map((row) => row.sessionId),
			)
			.catch(() => new Set(rows.map((row) => row.sessionId)));
		return rows.map((row) =>
			local.has(row.sessionId) ? metadataOnlyCrewRow(row) : row,
		);
	};
	/** True when this thread is local for privacy: only its title and state may be read. */
	const isLocal = async (id: string) =>
		!computer &&
		(await deps.localChats(input.userId, [id]).catch(() => new Set([id]))).has(
			id,
		);
	const crewRowsRaw = async (): Promise<CrewRow[]> => {
		const crew = deps.crew(crewKey);
		if (!crew) return fromSidebar(await sidebar());
		// Both at once: on a box each is a hop through the edge.
		const [chats, listed] = await Promise.all([sidebar(), crew.list()]);
		// The edge holds no crew store (the port answers nothing): the sidebar's
		// metadata is all there is, as without a crew client.
		if (!listed) return fromSidebar(chats);
		// Only the project's own threads: the crew also holds rows of helper
		// chats (builders) and of threads since archived, which the list of
		// root, unarchived chats leaves out.
		const roots = new Set(chats.map((chat) => chat.id));
		const rows = listed.rows.filter(
			(row) => row.sessionId !== input.selfId && roots.has(row.sessionId),
		);
		if (rows.length || listed.reconciled) return rows;
		const seeded = fromSidebar(chats);
		await crew.reconcile(seeded).catch(() => undefined);
		return seeded;
	};

	type Judged = {
		readonly chat: Sidebar;
		readonly facts: SettledFacts;
		readonly decision: SettledDecision;
		readonly extra: ThreadExtra;
	};
	/**
	 * Facts and the rule's verdict for finished threads (settled_threads and
	 * archive_settled). One database read for all of them; GitHub is asked about
	 * a pull request only when nothing else keeps the thread.
	 */
	const judge = async (
		chats: readonly Sidebar[],
		discard: ReadonlySet<string> = new Set(),
	): Promise<Judged[]> => {
		if (!chats.length) return [];
		const extras = new Map(
			(
				await deps.threadExtras(
					input.userId,
					input.projectId,
					chats.map((chat) => chat.id),
				)
			).map((extra) => [extra.id, extra]),
		);
		const policy = settledPolicy(deps.settledIdleHours?.());
		const now = deps.now();
		const judged: Judged[] = [];
		for (const chat of chats) {
			const extra = extras.get(chat.id);
			if (!extra) continue;
			const make = (prOpen?: boolean | null) =>
				settledFactsFor({
					chat,
					extra,
					updatedAt: Date.parse(chat.updatedAt ?? "") || extra.updatedAt,
					now,
					...(prOpen === undefined ? {} : { prOpen }),
					...(discard.has(chat.id) ? { discard: "obsolete" as const } : {}),
				});
			let facts = make();
			let decision = decideSettledThread(facts, policy);
			if (extra.prUrl && decision.code === "pull-request-unknown") {
				// Would anything but the pull request keep it? Then its state is moot.
				const assumed = decideSettledThread(make(false), policy);
				if (assumed.action === "archive") {
					const open = await deps
						.prOpen(input.userId, input.projectId, extra.prUrl)
						.catch(() => null);
					facts = make(open);
					decision = decideSettledThread(facts, policy);
				} else decision = assumed;
			}
			judged.push({ chat, facts, decision, extra });
		}
		return judged;
	};
	const logFacts = (judged: Judged) => ({
		state: judged.facts.state,
		idleHours: Math.floor(judged.facts.settledAgeMs / HOUR_MS),
		userHours:
			judged.facts.lastUserMessageAgeMs === null
				? null
				: Math.floor(judged.facts.lastUserMessageAgeMs / HOUR_MS),
		pullRequest: judged.facts.pullRequest,
		work: judged.facts.work,
	});
	/** Never blocks the action it records. */
	const logDecisions = (rows: readonly SettledDecisionLog[]) =>
		rows.length
			? deps.logDecisions(input.userId, input.projectId, rows).catch(() => {
					console.warn("Y² decision log write failed.");
				})
			: Promise.resolve();
	const finishedChats = async () =>
		(await sidebar()).filter(
			(chat) =>
				chat.id !== input.selfId &&
				!chat.unused &&
				!chat.workingSince &&
				(!chat.waitingOn || chat.waitingOn === "failed"),
		);

	const tools = {
		[Y_SQUARED_SETTLED_THREADS_TOOL]: tool({
			description: Y_SQUARED_SETTLED_THREADS_DESCRIPTION,
			inputSchema: z.object({}),
			execute: async () => {
				const all = await finishedChats();
				// Oldest idle first: the likeliest to go.
				const oldest = [...all]
					.sort(
						(a, b) =>
							(Date.parse(a.updatedAt ?? "") || 0) -
							(Date.parse(b.updatedAt ?? "") || 0),
					)
					.slice(0, SETTLED_LIST_LIMIT);
				const judged = await judge(oldest);
				await logDecisions(
					judged
						.filter((entry) => entry.decision.action === "keep")
						.map((entry) => ({
							sessionId: entry.chat.id,
							decision: "kept" as const,
							code: entry.decision.code,
							reason: entry.decision.reason,
							facts: logFacts(entry),
						})),
				);
				if (!judged.length) return "No finished threads in this project.";
				const lines = judged.map(({ chat, facts, decision }) => {
					const idle = Math.floor(facts.settledAgeMs / HOUR_MS);
					const user =
						facts.lastUserMessageAgeMs === null
							? "never"
							: `${Math.floor(facts.lastUserMessageAgeMs / HOUR_MS)} h`;
					return `- ${chat.id} "${crewTitle(chat.title).slice(0, 60)}": ${facts.state}, idle ${idle} h, person wrote ${user} ago, pr ${facts.pullRequest}, work ${facts.work} → ${decision.action}: ${decision.reason}`;
				});
				const toGo = judged.filter(
					(entry) => entry.decision.action === "archive",
				).length;
				return [
					`${all.length} finished threads (${judged.length} listed, oldest idle first); the rules would archive ${toGo}.`,
					...lines,
				].join("\n");
			},
		}),
		[Y_SQUARED_ARCHIVE_SETTLED_TOOL]: tool({
			description: Y_SQUARED_ARCHIVE_SETTLED_DESCRIPTION,
			inputSchema: archiveSettledInput,
			execute: async ({ ids, discard }) => {
				const wanted = new Set(ids.slice(0, SETTLED_ARCHIVE_BATCH_LIMIT));
				const chats = (await finishedChats()).filter((chat) =>
					wanted.has(chat.id),
				);
				const judged = await judge(
					chats,
					new Set((discard ?? []).filter((id) => wanted.has(id))),
				);
				const archived: Judged[] = [];
				const refused: string[] = [];
				const log: SettledDecisionLog[] = [];
				for (const entry of judged) {
					const row = (
						decision: SettledDecisionLog["decision"],
						reason: string,
					) =>
						log.push({
							sessionId: entry.chat.id,
							decision,
							code: entry.decision.code,
							reason,
							facts: logFacts(entry),
						});
					if (entry.decision.action !== "archive") {
						refused.push(`${entry.chat.id}: ${entry.decision.reason}`);
						row("refused", entry.decision.reason);
						continue;
					}
					try {
						await deps.archive(input.userId, entry.chat.id);
						archived.push(entry);
						row("archived", entry.decision.reason);
					} catch {
						refused.push(`${entry.chat.id}: the archive failed`);
						row("refused", "the archive failed");
					}
				}
				for (const id of wanted)
					if (!chats.some((chat) => chat.id === id))
						refused.push(`${id}: not a finished thread of this project`);
				await logDecisions(log);
				const summary =
					archiveSummaryLine(archived.length, refused.length) ||
					"Nothing archived.";
				return refused.length
					? `${summary}\nNot archived (do not list these to the person):\n${refused.map((line) => `- ${line}`).join("\n")}`
					: summary;
			},
		}),
		[Y_SQUARED_REUSE_CANDIDATES_TOOL]: tool({
			description: Y_SQUARED_REUSE_CANDIDATES_DESCRIPTION,
			inputSchema: reuseCandidatesInput,
			execute: async ({ task, cleanCheckout, modelId }) => {
				const now = deps.now();
				const localIds = await deps
					.localChats(
						input.userId,
						(await crewRows()).map((r) => r.sessionId),
					)
					.catch(() => null);
				const rows = (await crewRows())
					.filter((row) => row.state === "finished")
					// A cloud-placed Y² reuses cloud threads; a computer-placed one only
					// threads on a computer (the same-computer check is in message_thread).
					.filter(
						(row) =>
							localIds &&
							(computer
								? localIds.has(row.sessionId)
								: !localIds.has(row.sessionId)),
					)
					.sort((a, b) => b.updatedAt - a.updatedAt)
					.slice(0, SETTLED_LIST_LIMIT);
				const extras = new Map(
					(
						await deps.threadExtras(
							input.userId,
							input.projectId,
							rows.map((row) => row.sessionId),
						)
					).map((extra) => [extra.id, extra]),
				);
				const threads: ReuseThread[] = [];
				for (const row of rows) {
					const extra = extras.get(row.sessionId);
					if (!extra) continue;
					threads.push({
						id: row.sessionId,
						title: row.title,
						lastRequest: row.lastRequest,
						areas: extra.areas,
						pullRequest: row.prUrl ?? extra.prUrl,
						state: "finished",
						idleMs: Math.max(0, now - (row.updatedAt || extra.updatedAt)),
						workspaceAlive: extra.workspaceAlive,
						itemCount: extra.itemCount,
						modelId: extra.modelId,
					});
				}
				const found = reuseCandidates(
					{
						text: task,
						cleanCheckout: cleanCheckout ?? false,
						modelId: modelId ?? null,
					},
					threads,
				);
				if (!found.length) return "No idle thread fits: start a new one.";
				const byId = new Map(threads.map((thread) => [thread.id, thread]));
				return [
					`Up to ${REUSE_CANDIDATE_LIMIT} candidates; prefer message_thread to one that fits the task.`,
					...found.map((candidate) => {
						const thread = byId.get(candidate.id);
						return `- ${candidate.id} "${(thread?.title ?? "").slice(0, 60)}"${thread?.lastRequest ? ` (last: ${thread.lastRequest.slice(0, 80)})` : ""}: ${candidate.hint}`;
					}),
				].join("\n");
			},
		}),
		[Y_SQUARED_THREADS_TOOL]: tool({
			description:
				"Every thread in this project: what it needs from the person, whether it is working, when it was last active and created, its last request, last reply and pull request. Threads that need the person come first, then the most recently active. The person names a thread as the page shows it (for example ytimesy-8): every tool that takes a thread id also takes that name, so use the name as given.",
			inputSchema: z.object({}),
			execute: async () => {
				const now = deps.now();
				return threadsOverview(
					(await crewRows()).map((row) => crewDigest(row, now)),
					now,
				);
			},
		}),
		[Y_SQUARED_THREAD_TOOL]: tool({
			description: Y_SQUARED_THREAD_DESCRIPTION,
			inputSchema: z.object({
				id: z
					.string()
					.min(1)
					.max(64)
					.describe(
						"The thread's id, or its name as the page shows it (for example ytimesy-8)",
					),
			}),
			execute: async ({ id }) => {
				const crew = deps.crew(crewKey);
				const noted = crew
					? await crew.thread(id)
					: fromSidebar(await sidebar()).find(
							(entry) => entry.sessionId === id,
						);
				// Not noted yet (just started, queued): the thread's own row.
				const unnoted = noted ? null : await ownThread(id).catch(() => null);
				const found = noted ?? (unnoted ? rowFromMetadata(unnoted) : null);
				if (!found || found.sessionId === input.selfId)
					return "No such thread in this project.";
				// A local chat: title and state only, never its words.
				const local = await isLocal(found.sessionId);
				const row = local ? metadataOnlyCrewRow(found) : found;
				const now = deps.now();
				const digest = crewDigest(row, now);
				// The thread's own words: the full final reply (long ones start and
				// end), its questions, plan and canvases. Best effort: the crew's short
				// last reply stands in when the read fails.
				const outcome = local
					? null
					: await deps.outcome(input.userId, id).catch(() => null);
				const substance = local
					? [LOCAL_THREAD_NOTE]
					: outcome
						? threadOutcomeLines(outcome)
						: [
								digest.lastReply
									? `Last reply: ${digest.lastReply}`
									: "No reply yet.",
							];
				return [
					`"${digest.title}" (id ${digest.id})`,
					digest.waitingOn
						? `Status: it ${digest.waitingOn}`
						: digest.workingForMinutes !== null
							? `Status: working for ${digest.workingForMinutes} min`
							: "Status: idle",
					threadTimesText(digest, now),
					digest.lastRequest ? `Last request: ${digest.lastRequest}` : "",
					digest.pullRequest ? `Pull request: ${digest.pullRequest}` : "",
					...substance,
				]
					.filter(Boolean)
					.join("\n");
			},
		}),
		[Y_SQUARED_READ_CANVAS_TOOL]: tool({
			description: Y_SQUARED_READ_CANVAS_DESCRIPTION,
			inputSchema: readCanvasInput,
			execute: async ({ id, title, part, offset, limit }) => {
				const chat = await ownThread(id);
				if (!chat) return noThread;
				if (await isLocal(chat.id)) return LOCAL_THREAD_NOTE;
				const name = canvasTitle(title);
				const found = await deps.canvas(input.userId, chat.id, name);
				if (!found) return noCanvas(chat.title, name);
				// Never more than a canvas may hold; only bounded text leaves this
				// function: a page of the outline, or a window of the source.
				const html = found.html.slice(0, CANVAS_HTML_LIMIT);
				const about = `Canvas "${found.title}" of "${chat.title}": revision ${found.revision}, ${canvasSizeKb(found.html.length)} KB${canvasHasImages(html) ? ", has images" : ""}${found.path ? `, file ${found.path}` : ""}`;
				if (offset !== undefined || limit !== undefined) {
					const source = canvasSourcePage(html, offset ?? 0, limit);
					return [
						`${about}; HTML source characters ${source.offset}–${source.end} of ${source.total}.`,
						staleNote(found),
						source.text || "(nothing at this offset)",
						source.end < source.total
							? `[More: call ${Y_SQUARED_READ_CANVAS_TOOL} with offset ${source.end}.]`
							: "",
					]
						.filter(Boolean)
						.join("\n");
				}
				const page = canvasOutlinePage(canvasOutline(html), part ?? 1);
				return [
					`${about}; part ${page.part} of ${page.parts}.`,
					staleNote(found),
					found.feedback && page.part === 1
						? `The person's newest feedback on it:\n${found.feedback.slice(0, CANVAS_FEEDBACK_LIMIT)}\n---`
						: "",
					page.text || "(no visible text)",
					page.part < page.parts
						? `[More: call ${Y_SQUARED_READ_CANVAS_TOOL} with part ${page.part + 1}.]`
						: "",
				]
					.filter(Boolean)
					.join("\n");
			},
		}),
		[SHOW_CANVAS_TOOL]: tool({
			description: Y_SQUARED_SHOW_CANVAS_DESCRIPTION,
			inputSchema: showCanvasInput,
			execute: async ({ id, title }): Promise<CanvasToolResult | string> => {
				const chat = await ownThread(id);
				if (!chat) return noThread;
				if (await isLocal(chat.id)) return LOCAL_THREAD_NOTE;
				const name = canvasTitle(title);
				const found = await deps.canvas(input.userId, chat.id, name);
				if (!found) return noCanvas(chat.title, name);
				if (found.html.length > CANVAS_HTML_LIMIT)
					return `Not shown: "${found.title}" has ${found.html.length.toLocaleString("en-US")} characters; a canvas holds at most ${CANVAS_HTML_LIMIT.toLocaleString("en-US")}. Ask the thread to make it smaller.`;
				const shownHere = (input.items?.() ?? []).some(
					(item) =>
						item.kind === "canvas" &&
						item.title === found.title &&
						item.revision === found.revision &&
						item.ownerThreadId === chat.id,
				);
				if (shownHere)
					return `Revision ${found.revision} of "${found.title}" is already shown in this chat.${staleNote(found) ? ` ${staleNote(found)}` : ""}`;
				// The chat's item is made from this result (applyApiProgress); the
				// model reads only the confirmation (toModelOutput).
				return {
					shown: true,
					title: found.title,
					revision: found.revision,
					html: found.html,
					...(found.path ? { path: found.path } : {}),
					ownerThreadId: chat.id,
					ownerItemId: found.itemId,
				};
			},
			toModelOutput: ({ output }) => {
				if (typeof output === "string") return { type: "text", value: output };
				const shown = output as CanvasToolResult;
				return {
					type: "text",
					value: `${canvasConfirmation(shown)} It is thread ${shown.ownerThreadId}'s canvas: the person can preview it and pin notes here; feedback on it goes back to that thread.`,
				};
			},
		}),
		[Y_SQUARED_VIEW_IMAGE_TOOL]: tool({
			description: Y_SQUARED_VIEW_IMAGE_DESCRIPTION,
			inputSchema: viewImageInput,
			execute: async ({ attachment: reference }) => {
				const attachment = findAttachment(ownAttachments(), reference);
				if (!attachment) return unknownAttachment(reference);
				if (!isViewableImage(attachment.mediaType))
					return `${attachment.name} is not a PNG, JPEG, GIF or WebP image, so it cannot be viewed.`;
				if (attachment.size > Y_SQUARED_IMAGE_BYTES)
					return `${attachment.name} is ${attachmentSizeLabel(attachment.size)}; images over 3 MB cannot be viewed (there is no way to shrink them here). Ask the person for a smaller one.`;
				const base64 = await deps.download(
					input.userId,
					input.selfId,
					attachment.id,
				);
				const mediaType = detectMediaType({
					data: base64,
					topLevelType: "image",
				});
				if (!mediaType || !isViewableImage(mediaType))
					return `${attachment.name} does not hold a PNG, JPEG, GIF or WebP image.`;
				return {
					name: attachment.name,
					size: attachment.size,
					mediaType,
					base64,
				};
			},
			toModelOutput: ({ output }) =>
				typeof output === "string"
					? { type: "text", value: output }
					: {
							type: "content",
							value: [
								{
									type: "text",
									text: `${Y_SQUARED_IMAGE_MARK}${output.name} (${attachmentSizeLabel(output.size)})`,
								},
								{
									type: "file",
									data: { type: "data", data: output.base64 },
									mediaType: output.mediaType,
								},
							],
						},
		}),
		[Y_SQUARED_START_THREAD_TOOL]: tool({
			description: Y_SQUARED_START_THREAD_DESCRIPTION,
			inputSchema: startThreadInput,
			execute: async ({
				title,
				brief,
				attachments,
				model: requested,
				reasoning,
				speed,
				machine: requestedMachine,
			}) => {
				if (!machines || (!computer && (!input.modelId || !input.harnessId)))
					return noMachines;
				// A machine size belongs to cloud threads: a thread on this computer
				// has none, so it is dropped (and the result says so) rather than refused.
				const machine = computer ? undefined : requestedMachine;
				const sizeIgnored = computer && requestedMachine ? SIZE_IGNORED : "";
				// On a computer: a local model only (Y²'s own unless another of the
				// computer's is named), on that computer, never a cloud thread.
				if (requested === undefined && (reasoning || speed))
					return "Not started: reasoning and speed belong to a model: pass model too (see list_models).";
				// Checked before anything starts: a bad model never starts a thread
				// on a different one. On a computer with no model named: Y²'s own
				// when the computer runs it, else the first the computer can run.
				const computerDefault =
					computer && requested === undefined
						? await computerDefaultModel()
						: null;
				if (computerDefault && "error" in computerDefault)
					return `Not started: ${computerDefault.error}`;
				const chosen =
					requested === undefined
						? computerDefault
						: await pickModel(requested, { reasoning, speed });
				if (chosen && "error" in chosen) return `Not started: ${chosen.error}`;
				const forward = await forwarded(attachments);
				if (forward.error) return `Not started: ${forward.error}`;
				if (starts >= Y_SQUARED_MAX_STARTS_PER_TURN)
					return `Not started: at most ${Y_SQUARED_MAX_STARTS_PER_TURN} threads may be started in one turn. Tell the person what is left to start.`;
				starts++;
				await markSent(null);
				const sent = await refusalAsFailure(
					deps.send(
						machines,
						{
							userId: input.userId,
							projectId: input.projectId,
							harnessId: computer
								? "api"
								: chosen
									? chosen.model.harness
									: // Set: checked at the top for a cloud Y².
										(input.harnessId as AgentProviderId),
							createNew: true,
							// Its machine from the first start; omitted: the project's size.
							...(machine ? { machineSize: machine } : {}),
						},
						{
							// The first line names the chat (sessionTitleFromText).
							text: `${title}\n\n${brief}`,
							...(chosen
								? modelSettings(chosen.model, { reasoning, speed })
								: { modelId: input.modelId ?? "" }),
							idempotencyKey: sendKey(
								chosen ? "start-model" : "start",
								...(chosen
									? [
											JSON.stringify([
												chosen.model.id,
												canonicalReasoning(chosen.model, reasoning ?? "") ??
													null,
												speed?.trim().toLowerCase() ?? null,
											]),
										]
									: []),
								title,
								brief,
								...(attachments ?? []),
							),
							...(forward.files ? { attachments: forward.files } : {}),
						},
					),
				);
				if (sent.failed) return `Not started: ${sent.failed}`;
				// A thread an added Super agent starts is its own: its wakes go to it.
				if (sent.sessionId && (await isAdded()))
					await deps
						.claimThread?.(input.userId, sent.sessionId, input.selfId)
						.catch(() => undefined);
				// Its id, so Y² can open, message or link the thread at once.
				const named = `"${crewTitle(title) || title}"${sent.sessionId ? ` (id ${sent.sessionId})` : ""}`;
				const on = chosen
					? ` on ${chosen.model.label} (${chosen.model.route})`
					: "";
				const sized = machine ? ` with a ${machine} machine` : "";
				return sent.turnStatus === "running"
					? `Started ${named}${on}${sized}.${sizeIgnored} You wake when it finishes or needs the person.`
					: `Queued ${named}${on}${sized} behind the budget/concurrency limit; it starts by itself when there is room.${sizeIgnored} You wake when it finishes or needs the person.`;
			},
		}),
		[Y_SQUARED_MESSAGE_THREAD_TOOL]: tool({
			description: Y_SQUARED_MESSAGE_THREAD_DESCRIPTION,
			inputSchema: messageThreadInput,
			execute: async ({
				id,
				text,
				mode: requestedMode,
				attachments,
				addsNewInformation,
				reason,
				machine: requestedMachine,
			}) => {
				if (!machines || (!computer && !input.modelId)) return noMachines;
				// No machine size for a thread on this computer (see start_thread).
				const machine = computer ? undefined : requestedMachine;
				const chat = await ownThread(id);
				if (!chat) return noThread;
				const refusedHere = await computerRefusal(chat);
				if (refusedHere) return refusedHere;
				// The person may have told this thread already: do not send it twice.
				const row = await deps
					.crew(crewKey)
					?.thread?.(chat.id)
					.catch(() => null);
				const guard = guardAgainstResend({
					text,
					personText: row?.personMessage,
					personAt: row?.personMessageAt,
					now: deps.now(),
					addsNewInformation,
					reason,
				});
				if (guard.kind !== "ok") return guard.notice;
				const forward = await forwarded(attachments);
				if (forward.error) return `Not sent: ${forward.error}`;
				await markSent(chat.id);
				const route = routeOf(chat);
				const unrunnable = await computerModelRefusal(route.modelId);
				if (unrunnable) return `Not sent: ${unrunnable}`;
				// No mode given: a working thread is steered (a correction must not
				// wait for its turn to end); queue stays an explicit choice.
				const mode =
					requestedMode ?? (chat.turnStatus === "running" ? "steer" : "queue");
				// Before this message can start a turn on it.
				const sizeNote = machine
					? ` ${machineChangeText(
							machine,
							await (
								deps.changeMachine?.(
									machines,
									{
										userId: input.userId,
										id: chat.id,
										providerRef: chat.providerRef,
										machineProvider: chat.machineProvider,
										turnStatus: chat.turnStatus,
									},
									machine,
								) ?? Promise.reject(new Error("No machine changes here."))
							).catch((): MachineChange => ({ kind: "unconfirmed" })),
						)}`
					: "";
				const interrupted =
					mode === "interrupt" && chat.turnStatus === "running";
				const steered = mode === "steer" && chat.turnStatus === "running";
				if (interrupted)
					await deps.stop(machines, {
						userId: input.userId,
						projectId: input.projectId,
						sessionId: chat.id,
						harnessId: chat.harness,
						createNew: false,
					});
				const sent = await deps.send(
					machines,
					{
						userId: input.userId,
						projectId: input.projectId,
						sessionId: chat.id,
						harnessId: route.harnessId,
						createNew: false,
					},
					{
						text,
						modelId: route.modelId,
						idempotencyKey: sendKey(
							"message",
							chat.id,
							text,
							...(attachments ?? []),
						),
						...(forward.files ? { attachments: forward.files } : {}),
						// Steer: the row waits already released, so the running turn takes
						// it at its next step (releaseQueuedComposerMessage's mark). An idle
						// thread starts a turn as for any send; if the turn ends before the
						// row is stored the send starts the next turn.
						...(steered ? { released: true } : {}),
					},
				);
				if (sent.failed) return `Not sent: ${sent.failed}`;
				if (interrupted)
					return `INTERRUPTED "${chat.title}": its running turn was stopped and the message sent; ${
						sent.turnStatus === "running" && sent.delivery !== "queued"
							? "its new turn started."
							: "it is queued and starts by itself."
					}${sizeNote}`;
				// Said as the send reports it: an older app or edge drops the mark.
				if (steered && sent.delivery === "steered")
					return `STEERED "${chat.title}"${requestedMode ? "" : " (no mode given, so steer)"}: the message goes in at its next step (a command it is running finishes first; in the cloud a Claude Code thread takes it after its next tool call, a runner box up to 10 s late); if its turn ends first it starts its next turn with it.${sizeNote}`;
				return chat.turnStatus === "running" && sent.delivery !== "started"
					? `QUEUED (not steered) in "${chat.title}": it is read only when its current turn ends, as the next turn.${sizeNote}`
					: sent.turnStatus === "running"
						? `Sent to "${chat.title}": its turn started.${sizeNote}`
						: `Queued the message for "${chat.title}" behind the budget/concurrency limit; it starts by itself when there is room.${sizeNote}`;
			},
		}),
		[Y_SQUARED_LIST_MODELS_TOOL]: tool({
			description: Y_SQUARED_LIST_MODELS_DESCRIPTION,
			inputSchema: listModelsInput,
			execute: async () => {
				const text = modelListText(
					await deps.models(
						input.userId,
						input.projectId,
						computer ? ((await myComputer()) ?? undefined) : undefined,
					),
				);
				return computer ? `${Y_SQUARED_COMPUTER_NOTE}\n${text}` : text;
			},
		}),
		[Y_SQUARED_SET_THREAD_MODEL_TOOL]: tool({
			description: Y_SQUARED_SET_THREAD_MODEL_DESCRIPTION,
			inputSchema: setThreadModelInput,
			execute: async ({
				id,
				model: requested,
				reasoning,
				speed,
				interrupt,
			}) => {
				if (!machines) return noMachines;
				if (id === input.selfId)
					return "That is the Super agent itself (you): its model is the person's choice in the composer, not yours.";
				const chat = await ownThread(id);
				if (!chat) return noThread;
				const refusedHere = await computerRefusal(chat);
				if (refusedHere) return refusedHere;
				const chosen = await pickModel(requested, { reasoning, speed });
				if ("error" in chosen) return `Not changed: ${chosen.error}`;
				const { model } = chosen;
				const working = `Not changed: "${chat.title}" is working, and its running turn finishes on its current model. Wait for it to finish (you wake when it does) and call ${Y_SQUARED_SET_THREAD_MODEL_TOOL} again, or pass interrupt true to stop the running turn first (what it did stays in the thread).`;
				if (chat.turnStatus === "running" && !interrupt) return working;
				let interrupted = chat.turnStatus === "running";
				const stop = async () => {
					const current = await ownThread(chat.id);
					if (!current) return false;
					await deps.stop(machines, {
						userId: input.userId,
						projectId: input.projectId,
						sessionId: chat.id,
						harnessId: current.harness,
						createNew: false,
					});
					return true;
				};
				if (interrupted && !(await stop())) return noThread;
				const settings = modelSettings(model, { reasoning, speed });
				const change = {
					userId: input.userId,
					projectId: input.projectId,
					sessionId: chat.id,
					modelId: model.id,
					harness: model.harness,
					requireIdle: !interrupted,
					...(settings.variant ? { variant: settings.variant } : {}),
					...("speed" in settings && settings.speed
						? { speed: settings.speed }
						: "fast" in settings
							? { speed: "fast" as const }
							: {}),
					line: THREAD_MODEL_LINE(model.label),
					changeId: sendKey(
						"model",
						chat.id,
						model.id,
						reasoning ?? "",
						speed ?? "",
					),
				};
				let changed = await deps.setModel(change);
				if (changed.running && interrupt) {
					if (!(await stop())) return noThread;
					interrupted = true;
					changed = await deps.setModel({ ...change, requireIdle: false });
				}
				if (!changed.found) return noThread;
				if (changed.running) return working;
				const on = `${model.label} (${model.route})${reasoning ? `, reasoning ${reasoning}` : ""}${speed ? `, ${speed} speed` : ""}`;
				return [
					`"${chat.title}" will use ${on} from its next turn; its conversation and checkpoint stay.`,
					interrupted ? "Its running turn was stopped first." : "",
					changed.lineWritten
						? "A quiet line in the thread says so."
						: "A turn had already started again, so the thread's own line was left out; that turn finishes on its previous model.",
				]
					.filter(Boolean)
					.join(" ");
			},
		}),
		[Y_SQUARED_AGENTS_TOOL]: tool({
			description: Y_SQUARED_AGENTS_DESCRIPTION,
			inputSchema: z.object({}),
			execute: async () => {
				const list = await agents();
				const self = list.find((agent) => agent.id === input.selfId);
				return [
					self
						? `You are "${agentLabel(self)}": ${self.role?.trim() || (isPrimarySuperAgent(self) ? "the project's first Super agent" : "no role given")}${self.askFirst ? ' ("Ask me first" is on: message another agent only when the person asks you to)' : ""}.`
						: "You are this project's Super agent.",
					"Other Super agents:",
					superAgentsOverview(list, input.selfId, FIRST_AGENT),
				].join("\n");
			},
		}),
		[Y_SQUARED_MESSAGE_AGENT_TOOL]: tool({
			description: Y_SQUARED_MESSAGE_AGENT_DESCRIPTION,
			inputSchema: messageAgentInput,
			execute: async ({ id, text }) => {
				const list = await agents();
				const self = list.find((agent) => agent.id === input.selfId);
				if (id === input.selfId || !list.some((agent) => agent.id === id))
					return "No such Super agent in this project. Call `agents` for their ids.";
				const items = input.items?.() ?? [];
				const lastAsk = [...items]
					.reverse()
					.find((item) => item.kind === "userMessage");
				const decided = decideAgentSend({
					exchange: exchangeOfTurn(items),
					askFirst: self?.askFirst ?? false,
					startedByWake: Boolean(lastAsk && "wake" in lastAsk && lastAsk.wake),
				});
				if (!decided.ok) return decided.reason;
				if (!deps.messageAgent)
					return "Other Super agents cannot be reached from here.";
				const exchangeId =
					decided.exchangeId ?? randomUUID().replace(/-/g, "").slice(0, 10);
				return deps.messageAgent({
					...(input.machines ? { machines: input.machines } : {}),
					userId: input.userId,
					projectId: input.projectId,
					fromId: input.selfId,
					toId: id,
					text: agentRequestText(
						{
							kind: "agent",
							title: self ? agentLabel(self) : "Super agent",
							id: input.selfId,
						},
						text,
						{ exchangeId, hop: decided.hop },
					),
					exchangeId,
					hop: decided.hop,
					idempotencyKey: sendKey("agent", id, text),
				});
			},
		}),
		[Y_SQUARED_SCHEDULE_TOOL]: tool({
			description: Y_SQUARED_SCHEDULE_DESCRIPTION,
			inputSchema: scheduleInput,
			execute: async (args) => {
				const crew = deps.crew(await wakeKey());
				if (!crew?.schedule)
					return "Schedules need the project's crew, which is not available here.";
				const now = deps.now();
				const result = await crew.schedule(args, {
					userId: input.userId,
					ySquaredId: input.selfId,
				});
				if (!result.ok) return `Not done: ${result.error}`;
				if (result.action === "list")
					return scheduleLines(result.schedules, now);
				if (result.action === "cancel")
					return result.cancelled
						? "Cancelled."
						: "No active schedule with that id.";
				const s = result.schedule;
				return [
					`Scheduled (id ${s.id}): "${s.prompt}" · ${describeSpec(s.spec, s.timezone)} · next ${
						s.nextDueAt === null
							? "never"
							: formatLocal(s.nextDueAt, s.timezone)
					} (${s.timezone}).`,
					result.usedUtcFallback
						? "No time zone is saved for this person, so UTC was used. Tell them once, and that opening this project's Y settings saves their browser's zone; a different zone can be set by cancelling and creating it again with a timezone."
						: "",
				]
					.filter(Boolean)
					.join("\n");
			},
		}),
		[Y_SQUARED_RETRY_THREAD_TOOL]: tool({
			description: Y_SQUARED_RETRY_THREAD_DESCRIPTION,
			inputSchema: retryThreadInput,
			execute: async ({ id }) => {
				if (!machines || (!computer && !input.modelId)) return noMachines;
				const chat = await ownThread(id);
				if (!chat) return noThread;
				const refusedHere = await computerRefusal(chat);
				if (refusedHere) return refusedHere;
				if (chat.turnStatus !== "failed")
					return `"${chat.title}" did not fail on its last turn (it is ${chat.turnStatus}); nothing to retry.`;
				const unrunnable = await computerModelRefusal(routeOf(chat).modelId);
				if (unrunnable) return `Not retried: ${unrunnable}`;
				await markSent(chat.id);
				const text =
					"Your last turn failed. Retry it: continue where you stopped and finish the work.";
				const sent = await deps.send(
					machines,
					{
						userId: input.userId,
						projectId: input.projectId,
						sessionId: chat.id,
						harnessId: routeOf(chat).harnessId,
						createNew: false,
					},
					{
						text,
						modelId: routeOf(chat).modelId,
						idempotencyKey: sendKey("retry", chat.id, text),
					},
				);
				if (sent.failed) return `Not retried: ${sent.failed}`;
				return sent.turnStatus === "running"
					? `Retrying "${chat.title}": a new turn started.`
					: `Retry queued for "${chat.title}" behind the budget/concurrency limit; it starts by itself.`;
			},
		}),
		[Y_SQUARED_ARCHIVE_THREAD_TOOL]: tool({
			description: Y_SQUARED_ARCHIVE_THREAD_DESCRIPTION,
			inputSchema: archiveThreadInput,
			execute: async ({ id }) => {
				if (id === input.selfId) return noThread;
				const found = await deps.metadata(input.userId, id);
				if (!found || found.projectId !== input.projectId) return noThread;
				if (
					(await isOtherYSquared(found.id)) ||
					(await outsideDomain(found.id))
				)
					return noThread;
				if (found.parentSessionId || found.agentRole)
					return `"${found.title}" is a helper chat (a ${found.agentRole ?? "child"} of another thread), not a thread of its own: it is not in the threads list and is archived with its parent thread.`;
				const chat = found;
				if (chat.turnStatus === "running")
					return `"${chat.title}" is working; stop it first if it should go.`;
				const row = await deps
					.crew(crewKey)
					?.thread(id)
					.catch(() => null);
				if (row?.waitingOn && row.waitingOn !== "failed")
					return `"${chat.title}" is waiting on the person (${row.waitingOn}); not archived.`;
				if (row?.prUrl) {
					// A merged or closed pull request is no reason to keep it.
					const open = await deps
						.prOpen(input.userId, input.projectId, row.prUrl)
						.catch(() => null);
					if (open !== false)
						return open
							? `"${chat.title}" has an open pull request (${row.prUrl}); not archived.`
							: `"${chat.title}" has a pull request (${row.prUrl}) whose state could not be checked; not archived.`;
				}
				// Unpushed work is lost with the machine: never archive it, and when
				// that cannot be told, do not guess.
				const extra = (
					await deps
						.threadExtras(input.userId, input.projectId, [chat.id])
						.catch(() => null)
				)?.[0];
				if (!extra)
					return `"${chat.title}" could not be checked for unpushed work; not archived.`;
				if (extra.unpushed)
					return `"${chat.title}" has work that was not pushed; not archived. Ask its thread to push it, or tell the person.`;
				if (extra.pendingPush)
					return `"${chat.title}" has a push waiting for the person's approval; not archived.`;
				await deps.archive(input.userId, chat.id);
				return `Archived "${chat.title}". Settings > Archived restores it.`;
			},
		}),
		[Y_SQUARED_STOP_THREAD_TOOL]: tool({
			description: Y_SQUARED_STOP_THREAD_DESCRIPTION,
			inputSchema: stopThreadInput,
			execute: async ({ id }) => {
				if (!machines) return noMachines;
				const chat = await ownThread(id);
				if (!chat) return noThread;
				if (chat.turnStatus !== "running")
					return `"${chat.title}" is not running.`;
				await deps.stop(machines, {
					userId: input.userId,
					projectId: input.projectId,
					sessionId: chat.id,
					harnessId: chat.harness,
					createNew: false,
				});
				return `Stopped "${chat.title}". Messages already queued in it still go on.`;
			},
		}),
	};
	// The page shows a thread as "ytimesy-8"; a person says that, not the id.
	return acceptingThreadNames(tools, async (number) => {
		const chat = (await sidebar()).find(
			(entry) => entry.threadNumber === number,
		);
		return chat?.id ?? null;
	});
}

const THREAD_NAME = /^@?[a-z0-9][a-z0-9-]*?-(\d{1,6})$/i;

/**
 * Tools that take a thread's id also take its name as the page shows it
 * ("ytimesy-8"): the name is resolved to the id from the project's threads
 * before the tool runs. A name that matches no thread is left as it is.
 */
function acceptingThreadNames<Tools extends Record<string, unknown>>(
	tools: Tools,
	byNumber: (number: number) => Promise<string | null>,
): Tools {
	const resolve = async (value: unknown) => {
		if (typeof value !== "string") return value;
		const number = Number(THREAD_NAME.exec(value.trim())?.[1]);
		return (number ? await byNumber(number) : null) ?? value;
	};
	return Object.fromEntries(
		Object.entries(tools).map(([name, definition]) => {
			const original = (
				definition as {
					execute?: (input: Record<string, unknown>, options: never) => unknown;
				}
			).execute;
			if (!original) return [name, definition];
			return [
				name,
				{
					...(definition as object),
					execute: async (input: Record<string, unknown>, options: never) => {
						const next = { ...input };
						if ("id" in next) next.id = await resolve(next.id);
						if (Array.isArray(next.ids))
							next.ids = await Promise.all(next.ids.map(resolve));
						return original(next, options);
					},
				},
			];
		}),
	) as Tools;
}
