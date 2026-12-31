import { randomUUID } from "node:crypto";
import { type ToolSet, tool } from "ai";
import { Effect } from "effect";
import { z } from "zod";
import { agentSessionMachineSlug } from "#/domain/agent-session";
import {
	checkerWrapUpLeadMs,
	independentReviewBrief,
} from "#/domain/checker-brief";
import {
	CHECKER_WORKER_BRIEF_MAX,
	CHECKER_WORKER_TOOL,
	checkerWorkerBrief,
	checkerWorkerBudget,
	checkerWorkerModelRole,
	MAX_LIVE_CHECKER_WORKERS,
	MAX_STRONG_CHECKER_WORKERS,
} from "#/domain/checker-pair";
import { latestUserRequestText } from "#/domain/child-task-activity";
import { isComputerWorkspace } from "#/domain/computer-workspace";
import { AGENT_TOOL_DESCRIPTION } from "#/domain/delegation-policy";
import { fusionPairProfile } from "#/domain/fusion-pairs";
import type {
	CheckerMode,
	HelperMachine,
	LeadMode,
} from "#/domain/harness-variant";
import { WorkspaceId } from "#/domain/ids";
import { parseLocalRouteId } from "#/domain/local-route";
import type { FailoverConnection } from "#/domain/model-failover";
import { paidModelVerdict } from "#/domain/paid-model";
import { QUEUED_MESSAGES_PER_CHAT_LIMIT } from "#/domain/peer-inbox-injection";
import { posixShellQuoted } from "#/domain/posix-command";
import {
	type ModelRole,
	type ResolvedChildModel,
	type RoleModels,
	resolveRoleModel,
	roleModelFor,
} from "#/domain/role-models";
import { sessionItemsFromUnknown } from "#/domain/session-item";
import { USER_MESSAGE_BULK_KEYS } from "#/domain/session-item-projection";
import {
	beginSidekickRound,
	currentSidekickRound,
	harnessExplorationBrief,
	isActiveSidekick,
	lastAgentText,
	latestUserRequestId,
	newSidekickState,
	SIDEKICK_EXPLORE_NOTE,
	SIDEKICK_MAX_RESTARTS,
	type SidekickState,
	sidekickHandoffBrief,
	sidekickRestartsUsed,
	sidekickRoundLabel,
	sidekickRoundMessage,
	sidekickRoundsLeft,
	sidekickState,
} from "#/domain/sidekick";
import type { SidekickRoundKind } from "#/domain/sidekick-signals";
import {
	AGENT_SEND_TOOL,
	AGENT_TOOL,
	builderRemaining,
	isReaderRole,
	SUBAGENT_BRIEF_MAX,
	SUBAGENT_ROLES,
	SUBAGENT_TITLE_MAX,
	type SubagentBudget,
	type SubagentPlacement,
	type SubagentRemaining,
	type SubagentRole,
	subagentAdmission,
	subagentPlacement,
	type WriterPatch,
} from "#/domain/subagent";
import {
	pickSubagentModel,
	pickSubagentReasoning,
	SUBAGENT_MODEL_TOOL_NOTE,
	SUBAGENT_MODELS_DESCRIPTION,
	SUBAGENT_MODELS_TOOL,
	subagentModelFields,
	subagentModelListText,
	subagentModelPool,
	withheldPaidModels,
} from "#/domain/subagent-model-choice";
import {
	COULDNT_START_PREFIX,
	couldntStartMessage,
	hasInternalFailureText,
	plainStartReason,
	SUBAGENT_START_ATTEMPTS,
	SUBAGENT_START_BACKOFF_MS,
	type SubagentStartError,
	SubagentStartRefused,
	type SubagentStartStage,
	startStageError,
} from "#/domain/subagent-start";
import {
	type SubagentNode,
	type SubagentTreeSession,
	subagentNodeRemaining,
	subagentTree,
} from "#/domain/subagent-tree";
import { budgetTokenWeight } from "#/domain/subagent-usage";
import { Y_AGENT_TOOL_DESCRIPTION } from "#/domain/y-agent";
import type { ThreadModel } from "#/domain/y-squared-models";
import {
	HELPER_LEAD_STOPPED,
	releaseAgentTaskStart,
} from "../adapters/agent-capacity";
import {
	type AgentSessionRecord,
	agentSessionItemsOfKindsForOwner,
	saveAgentSessionProviderRef,
	saveAgentTaskState,
} from "../adapters/agent-sessions";
import { infrastructureAdmissionEnabled } from "../adapters/freestyle/usage-admission";
import { assertUsageWindowsOpen } from "../adapters/infrastructure-usage";
import {
	subagentTree as loadSubagentTree,
	mergeSubagentFork,
	requestSubagentStop,
	saveSidekickState,
	saveSubagentSpec,
	subagentAncestors,
	takeSubagentReport,
} from "../adapters/subagents";
import {
	interruptAgentWithMessage,
	queueAgentPeerMessage,
	queueAgentPeerMessageAfterTurn,
} from "./agent-peer-messaging";
import { openAgentTask } from "./agent-session-machine";
import type { AgentToolWorkspace } from "./agent-tool-workspace";
import { startPreparedAgentTask } from "./harness-workspace-session";
import { failoverConnections } from "./model-failover";
import { askAboutPaidModel, turnPausingModelOutput } from "./paid-model-ask";
import { markSidekickRoundStart } from "./sidekick-workspace";
import { retireSidekick } from "./subagent-runtime";
import {
	addWriterWorktree,
	clearUnrecordedWorktrees,
	parseSharedMachineProbe,
	releaseStoppedWriter,
	removeWriterWorktree,
	SHARED_MACHINE_PROBE,
	STOPPED_WORKTREE_MINUTES,
	sharedMachineRefusal,
	unrecordedWorktrees,
} from "./subagent-worktree";
import { forkWriterWorkspace } from "./subagent-writer";
import type { WorkspaceMachines } from "./workspace-machines";

/** What queueAgentPeerMessage delivers at most. */
const PEER_MESSAGE_MAX = 8_000;
/** The longest a reader's caller blocks on wait: true before the report arrives as a message instead. */
const MAX_WAIT_MS = 10 * 60_000;
const WAIT_POLL_MS = 3_000;

/** Everything the tools touch outside themselves; tests pass fakes. */
export type SubagentToolDeps = {
	readonly now: () => number;
	readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
	/** Without transcripts (subagentAncestors). */
	readonly ancestors: (
		userId: string,
		sessionId: string,
	) => Promise<readonly Omit<AgentSessionRecord, "items">[]>;
	/**
	 * Each session's `items` holds only what the tree reads (subagentTree in
	 * adapters/subagents.ts), not its whole transcript: read more with `itemsOfKinds`.
	 */
	readonly tree: (
		userId: string,
		rootId: string,
	) => Promise<readonly (SubagentTreeSession & AgentSessionRecord)[]>;
	/**
	 * Only the chat's transcript items of these kinds, in order: never the
	 * whole transcript (megabytes), which the tools only scan for one kind.
	 */
	readonly itemsOfKinds: (
		userId: string,
		sessionId: string,
		kinds: readonly string[],
	) => Promise<readonly unknown[]>;
	readonly openTask: typeof openAgentTask;
	readonly saveSpec: typeof saveSubagentSpec;
	readonly fork: typeof forkWriterWorkspace;
	readonly saveProviderRef: typeof saveAgentSessionProviderRef;
	readonly mergeFork: typeof mergeSubagentFork;
	readonly start: (
		scope: Parameters<typeof startPreparedAgentTask>[0],
		taskId: string,
		options?: { readonly reasoning?: string },
	) => Promise<unknown>;
	/**
	 * The models the lead may choose for a child (subagentModel=on): a cloud
	 * lead's own routes, or, for a chat on a computer, that computer's models.
	 * The tools filter it again by where the lead runs.
	 */
	readonly modelChoices: (
		userId: string,
		projectId: string,
		/** The lead's model id: a `local/` route means the chat is on a computer. */
		leadModelId: string,
	) => Promise<readonly ThreadModel[]>;
	/** Every route the user can use now (role models are checked against it). */
	readonly routes: (userId: string) => Promise<readonly FailoverConnection[]>;
	readonly markFailed: (sessionId: string) => Promise<unknown>;
	/** Undoes a failed start's reservation; false when its first turn is already queued. */
	readonly releaseStart: (
		userId: string,
		projectId: string,
		taskId: string,
	) => Promise<boolean>;
	/** One structured `subagent.start_failed` warning per failed attempt. */
	readonly logStartFailure: (event: SubagentStartFailure) => void;
	readonly takeReport: typeof takeSubagentReport;
	readonly message: typeof queueAgentPeerMessage;
	/** agent_send queue: waits behind the agent's running turn (several in order). */
	readonly queueAfterTurn: typeof queueAgentPeerMessageAfterTurn;
	/** agent_send interrupt: stops the running turn, keeps its queue, this message first. */
	readonly interrupt: typeof interruptAgentWithMessage;
	readonly stop: typeof requestSubagentStop;
	/** Lead mode fusion: the round's start snapshot, the sidekick's state and retirement. */
	readonly markRoundStart: typeof markSidekickRoundStart;
	readonly saveSidekick: typeof saveSidekickState;
	readonly retireSidekick: typeof retireSidekick;
	/** Refuses a new child (and its fork) while a usage window is exhausted. */
	readonly usageWindowsOpen: (userId: string) => Promise<void>;
};

// Resolved at call time, so a test that mocks one of these modules does not
// need every export the tools use.
export const subagentToolDefaultDeps: SubagentToolDeps = {
	now: () => Date.now(),
	sleep: (ms, signal) =>
		new Promise((resolve) => {
			const timer = setTimeout(done, ms);
			function done() {
				clearTimeout(timer);
				signal.removeEventListener("abort", done);
				resolve();
			}
			signal.addEventListener("abort", done, { once: true });
		}),
	ancestors: (...args) => subagentAncestors(...args),
	tree: (...args) => loadSubagentTree(...args),
	itemsOfKinds: async (userId, sessionId, kinds) =>
		(
			await agentSessionItemsOfKindsForOwner(userId, [sessionId], kinds, {
				omit: USER_MESSAGE_BULK_KEYS,
			})
		).get(sessionId) ?? [],
	openTask: (...args) => openAgentTask(...args),
	saveSpec: (...args) => saveSubagentSpec(...args),
	fork: (...args) => forkWriterWorkspace(...args),
	saveProviderRef: (...args) => saveAgentSessionProviderRef(...args),
	mergeFork: (...args) => mergeSubagentFork(...args),
	start: async (scope, taskId, options) => {
		// Either, not runPromise: a failure keeps its typed error and cause
		// instead of becoming a FiberFailure.
		const result = await Effect.runPromise(
			Effect.result(startPreparedAgentTask(scope, taskId, options)),
		);
		if (result._tag === "Failure") throw result.failure;
		return result.success;
	},
	routes: (userId) => failoverConnections(userId),
	modelChoices: async (userId, projectId, leadModelId) => {
		// A cloud lead's routes; a computer's chat gets its own list from the
		// device's turn ports.
		const { models, askBeforePaid } = await (
			await import("./y-squared-models")
		).ySquaredThreadModels(userId, projectId);
		return withheldPaidModels(models, leadModelId, askBeforePaid ?? true);
	},
	markFailed: (sessionId) => saveAgentTaskState(sessionId, "failed"),
	releaseStart: (...args) => releaseAgentTaskStart(...args),
	logStartFailure: (event) => logSubagentStartFailure(event),
	takeReport: (...args) => takeSubagentReport(...args),
	message: (...args) => queueAgentPeerMessage(...args),
	queueAfterTurn: (...args) => queueAgentPeerMessageAfterTurn(...args),
	interrupt: (...args) => interruptAgentWithMessage(...args),
	stop: (...args) => requestSubagentStop(...args),
	markRoundStart: (...args) => markSidekickRoundStart(...args),
	saveSidekick: (...args) => saveSidekickState(...args),
	retireSidekick: (...args) => retireSidekick(...args),
	usageWindowsOpen: async (userId) => {
		if (infrastructureAdmissionEnabled()) await assertUsageWindowsOpen(userId);
	},
};

export type SubagentStartFailure = {
	readonly stage: SubagentStartStage;
	readonly retryable: boolean;
	readonly cause: string;
	readonly attempt: number;
};

/** Names no user content: the failed call's message only, bounded and scrubbed. */
function logSubagentStartFailure(event: SubagentStartFailure) {
	console.warn("subagent.start_failed", {
		stage: event.stage,
		retryable: event.retryable,
		attempt: event.attempt,
		cause: event.cause
			.replace(
				/(?:Bearer\s+|\b(?:sk|ghp|gho|xox[bp])[-_])[A-Za-z0-9._-]{8,}/g,
				"[redacted]",
			)
			.slice(0, 300),
	});
}

export type SubagentToolContext = {
	/** The unwrapped machines (a fork and the parent's VM are both addressed). */
	readonly machines: WorkspaceMachines;
	/** The calling agent: the builder or a subagent below level 3. */
	readonly parent: AgentSessionRecord;
	readonly workspace: () => Promise<AgentToolWorkspace>;
	readonly signal: AbortSignal;
	/** A durable step's own deadline for blocking calls. */
	readonly waitDeadlineAt?: number;
	/** A model per role (harness variant roleModels); children inherit the parent's model otherwise. */
	readonly roleModels?: RoleModels;
	/** Harness variant subagentModel=on: `agent` takes model and reasoning, and `agent_models` lists the choices. */
	readonly modelChoice?: boolean;
	/** A person reads this chat and can answer a question card (a root chat outside an evaluation). */
	readonly personCanAnswer?: boolean;
	/** Harness variant helperMachine: worktree lets a writer share this machine in its own git worktree. */
	readonly helperMachine?: HelperMachine;
	/** Harness variant lead: fusion makes the root's first writer a persistent sidekick. */
	readonly lead?: LeadMode;
	/** Harness variant y=on: the root is Y, and its writers' patches are applied for it (src/domain/y-agent.ts). */
	readonly y?: boolean;
	/**
	 * The parent turn's reasoning effort: a child on another model gets it
	 * unless its roleModels entry sets one (a same-model child inherits the
	 * parent turn's settings when its first turn is sent).
	 */
	readonly parentReasoning?: string;
	/** Harness variant rigor=on: the checker's brief gets the rigor checks. */
	readonly rigor?: boolean;
	/** Harness variant checkerMode=pair: a checker is a judge with a worker (src/domain/checker-pair.ts). */
	readonly checkerMode?: CheckerMode;
	/**
	 * Lead mode fusion: called when a sidekick round starts, so the lead's
	 * turn stops writing to the shared checkout at once (fusion-lead.ts).
	 */
	readonly onSidekickRound?: () => void;
	/** Lead mode fusion: resolves once the lead's writing calls already started have finished. */
	readonly leadWritesSettled?: () => Promise<void>;
	/** Lead mode fusion: the lead's background commands still running (they may write while the sidekick works). */
	readonly leadBackgroundCommands?: () => readonly string[];
	readonly deps?: Partial<SubagentToolDeps>;
};

/**
 * Told to a finished writer resumed after its fork was released: it now
 * works on a fresh fork of its parent's checkout, where its earlier work is
 * the git ref of its report.
 */
function releasedWriterNote(patch: WriterPatch | null | undefined) {
	return `Your earlier VM was released after your report; you now work on a fresh fork of your parent's current checkout.${patch?.ref ? ` Your earlier work is at git ref ${patch.ref} there: if \`git diff ${patch.base} ${patch.ref}\` shows changes your checkout lacks, merge or apply them before continuing.` : ""}`;
}

/** A sidekick started before the shared checkout, on its own fork. */
const FORKED_SIDEKICK = "it ran on a fork from before the shared checkout";
function forkedSidekick(session: AgentSessionRecord | undefined) {
	return !!session?.agentFork?.vmId && !session.agentFork.deletedAt;
}

/**
 * Retires an idle sidekick that still has its own fork (started before the
 * shared checkout): its next round starts a fresh sidekick in the lead's
 * checkout instead. True when it was retired.
 */
async function retireForkedSidekick(
	context: SubagentToolContext,
	deps: SubagentToolDeps,
	session: (SubagentTreeSession & AgentSessionRecord) | undefined,
	live: boolean,
) {
	if (
		!session ||
		live ||
		!forkedSidekick(session) ||
		!isActiveSidekick(session)
	)
		return false;
	await deps.retireSidekick(context.machines, session, FORKED_SIDEKICK);
	return true;
}

/** The lead's background commands still running, as a note for the sidekick's round message. */
function backgroundNote(context: SubagentToolContext) {
	const ids = context.leadBackgroundCommands?.() ?? [];
	return ids.length
		? `Main has background commands still running in this checkout (${ids.join(", ")}); they may write files while you work.`
		: "";
}

const ROLE_TEXT =
	"writer: edits code on a fork of your VM and returns a patch; researcher, reviewer: read-only on your VM; checker: independent pass/fail of your current work against the user's task";
/** Lead mode fusion: the writer is the sidekick, in the lead's own checkout. */
const LEAD_ROLE_TEXT =
	"writer: your writer, which works in your own checkout while your edits and commands are paused (its changes stay uncommitted in your working tree for you to review); researcher, reviewer: read-only on your VM; checker: independent pass/fail of your current work against the user's task";

const agentInput = z.object({
	role: z.enum(SUBAGENT_ROLES).describe(ROLE_TEXT),
	title: z
		.string()
		.min(1)
		.max(SUBAGENT_TITLE_MAX)
		.describe(
			'Its task in a few plain words, e.g. "Read package metadata"; not a slug or a name (the chat names it, e.g. "research-1")',
		),
	brief: z
		.string()
		.max(SUBAGENT_BRIEF_MAX)
		.optional()
		.describe(
			"Self-contained: goal, context (paths, findings, working commands), constraints, what not to touch, report format. Required except for checker, which takes none.",
		),
	wait: z
		.boolean()
		.optional()
		.describe(
			"Readers only: block until the report (default false: keep working, the report arrives as a message)",
		),
});

/** Lead mode fusion: the lead marks a round as exploration. */
const exploreField = z
	.boolean()
	.optional()
	.describe(
		"Writer only: an exploration round. It changes no files and returns the relevant file paths, key snippets with line ranges, the check commands and open questions for you to plan from.",
	);

/** helperMachine=worktree: the lead's way to ask for isolation. */
const separateMachineField = z
	.boolean()
	.optional()
	.describe(
		"Writer only: give it a machine of its own, a copy of yours. Set it when its work would disturb yours: a fixed port, a shared database or service, or system packages.",
	);
const SHARED_MACHINE_TOOL_NOTE =
	' A writer normally works on your machine in its own git worktree and branch (vm: "worktree"), so it shares your memory, ports and services but never your files (builds and full test runs there take turns); it gets a machine of its own (vm: "fork") when you set separate_machine or yours has no room.';

const AGENT_SEND_MODES = ["steer", "queue", "interrupt"] as const;
/** The one line of guidance on choosing a mode (also in the agent instructions). */
const AGENT_SEND_MODE_TEXT =
	"steer (default): delivered at the agent's next step, no extra turn; queue: delivered after its current turn ends, as its next turn (several may wait, in order); interrupt: stops its running turn, then this message starts its next turn before any queued ones. Steer for a correction while it works (no extra turn), queue when the next instruction can wait for its report, interrupt only to stop wrong work. An idle agent starts its next round with the message in every mode.";

const sendInput = z.object({
	id: z.string().min(1).max(20).describe('The agent id, e.g. "1.2"'),
	message: z
		.string()
		.min(1)
		.max(8_000)
		.optional()
		.describe(
			"The message. Delivered per mode (default steer: at the agent's next step).",
		),
	mode: z.enum(AGENT_SEND_MODES).optional().describe(AGENT_SEND_MODE_TEXT),
	stop: z.boolean().optional().describe("Wrap up now and report what is done"),
});

type Tree = {
	/** The calling agent (with its items) or an ancestor (without them). */
	root: Omit<AgentSessionRecord, "items"> & { readonly items?: unknown };
	sessions: readonly (SubagentTreeSession & AgentSessionRecord)[];
	nodes: readonly SubagentNode[];
};

/**
 * The builder's delegation tools (docs/subagents.md): `agent` starts a
 * child in the background with a self-contained brief, `agent_send` steers
 * or stops one. Children's reports arrive as messages. Admission (depth,
 * live children, tree size, budget) is checked first; a refusal is a tool
 * error telling the agent to do the work itself.
 */
export function subagentTools(context: SubagentToolContext): ToolSet {
	const deps = { ...subagentToolDefaultDeps, ...context.deps };
	const { parent } = context;
	const loadTree = () => loadTreeFor(deps, parent);

	// Lead mode fusion: the root's writer is its persistent sidekick, and the
	// lead may mark a round as exploration.
	const isLead = context.lead === "fusion" && !parent.parentSessionId;
	const requestKey = () =>
		latestUserRequestId(sessionItemsFromUnknown(parent.items));
	const isY = !!context.y && !parent.parentSessionId && !isLead;
	// The lead's choice of a child's model (harness variant subagentModel=on).
	// Off: the tool's text and schema are exactly what they were.
	const choosesModel = !!context.modelChoice && !isY;
	// A writer may share this machine. Off: text and schema exactly as before.
	const sharesMachine =
		context.helperMachine === "worktree" &&
		!isLead &&
		!isReaderRole(parent.agentRole);
	const agentDescription = isY
		? Y_AGENT_TOOL_DESCRIPTION
		: isLead
			? "Start a subagent. It sees only your brief (never this conversation), works within its own budget and reports back as a message. Your writer persists for this chat and works directly in your checkout: while it works your edits and commands are refused, its report wakes you, and you review its changes in place with git diff. Readers share your VM read-only and run in the background. Returns its id and budget."
			: sharesMachine
				? AGENT_TOOL_DESCRIPTION.replace(
						"gets a fork of your VM",
						"works in its own git worktree",
					)
				: AGENT_TOOL_DESCRIPTION;
	const agentSchema = isLead
		? agentInput.extend({
				role: z.enum(SUBAGENT_ROLES).describe(LEAD_ROLE_TEXT),
				explore: exploreField,
			})
		: agentInput;
	const agent = tool({
		description: `${agentDescription}${choosesModel ? SUBAGENT_MODEL_TOOL_NOTE : ""}${sharesMachine ? SHARED_MACHINE_TOOL_NOTE : ""}`,
		inputSchema: agentSchema.extend({
			...(choosesModel ? subagentModelFields : {}),
			...(sharesMachine
				? {
						role: z
							.enum(SUBAGENT_ROLES)
							.describe(
								ROLE_TEXT.replace(
									"on a fork of your VM",
									"in its own git worktree",
								),
							),
						separate_machine: separateMachineField,
					}
				: {}),
			// Typed as the fields every agent has; `execute` names the optional ones.
		}) as typeof agentInput,
		...(choosesModel ? { toModelOutput: turnPausingModelOutput } : {}),
		execute: async (
			input: z.infer<typeof agentInput> & {
				explore?: boolean;
				model?: string;
				reasoning?: string;
				separate_machine?: boolean;
			},
		) => {
			const role: SubagentRole = input.role;
			// Before any await: a write in the same batch must already see the round.
			if (isLead && role === "writer") context.onSidekickRound?.();
			if (role === "checker" && input.brief?.trim())
				throw new Error(
					"A checker takes no brief: the runtime gives it the user's task and your deliverable, so its verdict stays independent.",
				);
			if (role !== "checker" && !input.brief?.trim())
				throw new Error("A brief is required for this role.");
			if (input.wait && !isReaderRole(role))
				throw new Error(
					"Only readers can be awaited; a writer's report arrives as a message.",
				);
			if (role === "writer" && isReaderRole(parent.agentRole))
				throw new Error(
					"A read-only agent cannot start a writer; report what should change instead.",
				);
			if (input.separate_machine && role !== "writer")
				throw new Error("separate_machine applies only to a writer.");
			if (input.explore && !(isLead && role === "writer"))
				throw new Error("explore applies only to your writer.");
			const chosen = choosesModel
				? await chooseChildModel(context, deps, role, {
						model: input.model,
						reasoning: input.reasoning,
						persistent: isLead && role === "writer",
					})
				: undefined;
			if (chosen && "asks" in chosen)
				return askAboutPaidModel(chosen.asks) as never;
			// Lead mode fusion: the root's writer is its one persistent sidekick.
			const sidekick = isLead && role === "writer";
			let handoff = (brief: string) => brief;
			if (sidekick) {
				const tree = await loadTree();
				const alive = tree.nodes.find(
					(node) =>
						node.parentId === parent.id &&
						isActiveSidekick(
							tree.sessions.find((session) => session.id === node.id),
						),
				);
				const replaced =
					alive &&
					(await retireForkedSidekick(
						context,
						deps,
						tree.sessions.find((session) => session.id === alive.id),
						alive.live,
					));
				if (alive && !replaced)
					throw new Error(
						`Your writer ${alive.label} is still available (${alive.live ? "working" : "idle"}): send it the next brief or feedback with ${AGENT_SEND_TOOL} (id ${alive.label}) instead of starting another writer. To replace it, stop it first (${AGENT_SEND_TOOL} with stop: true).`,
					);
				// A restart: the fresh writer gets a handoff from the last retired one.
				const key = requestKey();
				const retired = tree.nodes.flatMap((node) => {
					const session = tree.sessions.find((entry) => entry.id === node.id);
					const state = sidekickState(session);
					return node.parentId === parent.id && state?.retired && session
						? [{ node, session, state }]
						: [];
				});
				if (
					sidekickRestartsUsed(
						retired.map((entry) => entry.state),
						key,
					) > SIDEKICK_MAX_RESTARTS
				)
					throw new Error(
						`Your writer was restarted ${SIDEKICK_MAX_RESTARTS} times for this request. Tell the user what is blocked and what you would try next.`,
					);
				const last = retired
					.filter((entry) => entry.state.requestKey === key)
					.sort((a, b) =>
						(a.state.retired?.at ?? "").localeCompare(
							b.state.retired?.at ?? "",
						),
					)
					.at(-1);
				if (last && input.brief?.trim()) {
					// The tree holds only some of its items: its last report is
					// read from its agent messages.
					const items = sessionItemsFromUnknown(
						await deps.itemsOfKinds(last.session.userId, last.session.id, [
							"agentMessage",
						]),
					);
					const round = currentSidekickRound(last.state);
					handoff = (brief) =>
						sidekickHandoffBrief({
							previous: last.node.label,
							reason: last.state.retired?.reason ?? "retired",
							lastReport: lastAgentText(items),
							changes: round?.base
								? `git diff ${round.base} shows its last round's changes`
								: "git status shows them",
							message: brief,
						});
				}
			}
			const workspace = await context.workspace();
			const { childId, budget, placement, model, notice } = await spawnSubagent(
				context,
				deps,
				{
					role,
					modelRole: role,
					...(chosen ? { choice: chosen } : {}),
					...(input.separate_machine ? { separateMachine: true } : {}),
					...(role === "checker" && context.checkerMode === "pair"
						? { pair: "judge" as const }
						: {}),
					sidekick: sidekick
						? {
								kind: input.explore ? "explore" : "build",
								requestKey: requestKey(),
							}
						: undefined,
					title: input.title,
					brief: async (tree) =>
						role === "checker"
							? await checkerBriefFor(context, tree.root, workspace)
							: handoff(
									`${(input.brief as string).trim()}${input.explore ? `\n\n${SIDEKICK_EXPLORE_NOTE}` : ""}`,
								),
				},
				workspace,
			);
			const node = (await loadTree()).nodes.find(
				(entry) => entry.id === childId,
			);
			const label = node?.label ?? "?";
			const started = {
				id: label,
				// The name the chat shows for it; use it when you tell the user.
				...(node ? { name: node.name } : {}),
				taskId: childId,
				role,
				vm: placement,
				model: model.label,
				budget: publicBudget(budget, model.listedModelId),
				...(notice ? { modelNotice: notice } : {}),
				// Starting is not finishing: until its report arrives the work is not done.
				...(!budget.sidekick && !input.wait
					? {
							status:
								"running: not finished. Its report arrives as a message that wakes you; until then say what you started, never that the work is done.",
						}
					: {}),
				...(budget.sidekick
					? {
							sidekick: `Your persistent writer for this chat: up to ${budget.sidekick.maxRounds} rounds per user request, steps and minutes per round. It works in your checkout; while it works your edits and commands are refused, so tell the user where things stand and end your turn. Its report wakes you; review its changes in place. Then send feedback or the next brief with ${AGENT_SEND_TOOL} (also on the user's later messages); it keeps its context.`,
						}
					: {}),
			};
			if (!input.wait) return started;
			const report = await waitForReport(context, deps, childId, budget);
			return report
				? { ...started, ...report }
				: {
						...started,
						note: "Still running; its report will arrive as a message.",
					};
		},
	});

	const agentSend = tool({
		description: isLead
			? `Message one of your subagents or stop it (it wraps up and reports what is done). Mode: ${AGENT_SEND_MODE_TEXT} A message to your idle writer starts its next round in your checkout; its report wakes you. A finished reader resumes with the message. Your writer takes only steer while it works.`
			: `Message one of your running subagents or stop it (it wraps up and reports what is done). Mode: ${AGENT_SEND_MODE_TEXT} A finished agent resumes with the message.`,
		inputSchema: isLead
			? sendInput.extend({ explore: exploreField })
			: sendInput,
		execute: async (
			input: z.infer<typeof sendInput> & { explore?: boolean },
		) => {
			if (!input.message && !input.stop)
				throw new Error("Pass a message, stop: true, or both.");
			// Before any await: a message usually starts a sidekick round, and a
			// write in the same batch must already see it (the next step's gate
			// lifts this when no round runs).
			if (isLead && input.message && !input.stop) context.onSidekickRound?.();
			const tree = await loadTree();
			const target = tree.nodes.find(
				(node) => node.label === input.id && node.parentId === parent.id,
			);
			if (!target)
				throw new Error(
					`No agent ${input.id} of yours. Your agents: ${
						tree.nodes
							.filter((node) => node.parentId === parent.id)
							.map((node) => `${node.label} (${node.role}, ${node.state})`)
							.join(", ") || "none"
					}.`,
				);
			const session = tree.sessions.find((entry) => entry.id === target.id);
			const sidekick = sidekickState(session);
			if (
				sidekick &&
				session &&
				input.message &&
				!input.stop &&
				(await retireForkedSidekick(context, deps, session, target.live))
			) {
				const workspace = await context.workspace();
				const spawned = await spawnSubagent(
					context,
					deps,
					{
						role: "writer",
						modelRole: "writer",
						title: session.title,
						sidekick: {
							kind: input.explore ? "explore" : "build",
							requestKey: requestKey(),
						},
						brief: async () =>
							`${input.message?.trim()}${input.explore ? `\n\n${SIDEKICK_EXPLORE_NOTE}` : ""}`,
					},
					workspace,
				);
				const label =
					(await loadTree()).nodes.find((node) => node.id === spawned.childId)
						?.label ?? "?";
				return {
					id: label,
					status: `sidekick ${target.label} ran on a fork from before the shared checkout and is retired; sidekick ${label} took this brief in your checkout, round 1/${spawned.budget.sidekick?.maxRounds ?? "?"} started`,
					note: `Use id ${label} from now on.`,
					delivery: "now",
				};
			}
			if (sidekick && session) {
				const handled = await sendToSidekick(context, deps, {
					target,
					session,
					state: sidekick,
					message: input.message,
					stop: !!input.stop,
					kind: input.explore ? "explore" : "build",
					requestKey: requestKey(),
				});
				if (handled) return handled;
			}
			const mode = input.mode ?? "steer";
			// One that waits to be woken is at rest: a message starts its next turn now.
			const working = target.live && target.state !== "waiting";
			if (
				mode !== "steer" &&
				input.message &&
				!input.stop &&
				target.live &&
				sidekick
			)
				throw new Error(
					`Your writer ${target.label} is working: a ${mode} would start a round outside its budget. Use steer for a correction now, or wait for its report (it wakes you) and send the next brief.`,
				);
			const sentToRunning = !!input.message && !input.stop && working;
			if (mode === "queue" && sentToRunning && input.message) {
				const queued = await deps.queueAfterTurn(
					parent,
					target.id,
					input.message,
					randomUUID(),
				);
				if (queued === "full")
					throw new Error(
						`${target.label} already has ${QUEUED_MESSAGES_PER_CHAT_LIMIT} messages waiting. Let it work through them, or use steer or interrupt.`,
					);
				if (queued === "queued")
					return {
						id: target.label,
						name: target.name,
						status: "message queued",
						delivery: "after turn",
						note: "It starts its next turn with this message when its current turn ends, after any messages queued before it.",
					};
				// Its turn ended meanwhile: it is idle now, as the send below says.
			}
			if (mode === "interrupt" && sentToRunning && input.message) {
				await deps.interrupt(
					context.machines,
					parent,
					target.id,
					input.message,
					randomUUID(),
				);
				return {
					id: target.label,
					name: target.name,
					status: "interrupted; message sent",
					delivery: "interrupt",
					note: "Its running turn was stopped; this message starts its next turn before any messages queued earlier, which still follow.",
				};
			}
			if (input.stop) await deps.stop(target.id);
			const released =
				!!input.message &&
				!input.stop &&
				!target.live &&
				!!(session?.agentFork?.deletedAt || session?.agentFork?.releasingAt);
			const text = [
				released ? releasedWriterNote(session?.agentFork?.patch) : undefined,
				input.message,
				input.stop
					? "Your parent asked you to stop: start nothing new, finish the step you are on, and write your report now (what is done, how it was verified, what is not)."
					: undefined,
			]
				.filter(Boolean)
				.join("\n\n");
			await deps.message(parent, target.id, text, randomUUID());
			// A message to an idle agent has no step to wait for: it starts its next round.
			const idle = !!input.message && !input.stop && !working;
			return {
				id: target.label,
				name: target.name,
				status: input.stop ? "stopping" : "message queued",
				delivery: idle ? "now" : "next step",
				...(idle
					? {
							note: "The agent was idle, so this message starts its next round (a new turn) in every mode.",
						}
					: {}),
			};
		},
	});

	return {
		[AGENT_TOOL]: agent,
		[AGENT_SEND_TOOL]: agentSend,
		...(choosesModel
			? {
					[SUBAGENT_MODELS_TOOL]: tool({
						description: SUBAGENT_MODELS_DESCRIPTION,
						inputSchema: z.object({}),
						execute: async () =>
							subagentModelListText(
								await modelPool(context, deps),
								isOnComputer(parent),
								parent.listedModelId ?? undefined,
							),
					}),
				}
			: {}),
	};
}

/** A chat on a computer runs a `local/` model: its helpers stay on that computer. */
function isOnComputer(parent: Pick<AgentSessionRecord, "listedModelId">) {
	return !!parent.listedModelId && !!parseLocalRouteId(parent.listedModelId);
}

/**
 * What a lead may choose from: the deps' list, filtered by where the lead
 * runs (a computer's chat only that computer's models, a cloud chat never one
 * of them). A list that cannot be read refuses the choice; it never widens it.
 */
async function modelPool(context: SubagentToolContext, deps: SubagentToolDeps) {
	const { parent } = context;
	const leadModelId = parent.listedModelId ?? "";
	let models: readonly ThreadModel[];
	try {
		models = await deps.modelChoices(
			parent.userId,
			parent.projectId,
			leadModelId,
		);
	} catch {
		models = [];
	}
	return subagentModelPool(models, leadModelId);
}

/**
 * The lead's explicit model and reasoning for one child; undefined when it
 * passed neither (roleModels or the parent's model applies as before). Checked
 * before anything starts: a refusal is a one-line tool error.
 */
async function chooseChildModel(
	context: SubagentToolContext,
	deps: SubagentToolDeps,
	role: SubagentRole,
	input: {
		readonly model?: string;
		readonly reasoning?: string;
		readonly persistent: boolean;
	},
): Promise<
	| { model: ResolvedChildModel; notice?: string }
	/** The person is asked before this one runs. */
	| { asks: ThreadModel }
	| undefined
> {
	if (input.model === undefined && input.reasoning === undefined)
		return undefined;
	if (role === "checker")
		throw new Error("A checker's model is the harness's choice.");
	if (input.persistent)
		throw new Error("Your persistent writer keeps its own model.");
	const pool = await modelPool(context, deps);
	const { model: request, reasoning } = input;
	if (request !== undefined) {
		const picked = pickSubagentModel({
			request,
			...(reasoning !== undefined ? { reasoning } : {}),
			pool,
			...(context.parentReasoning
				? { parentEffort: context.parentReasoning }
				: {}),
		});
		if (picked.ok) return { model: picked.model };
		if (!picked.asksFirst) throw new Error(picked.error);
		const { model, picked: agreed } = picked.asksFirst;
		const verdict = paidModelVerdict({
			model,
			items: await peopleItems(deps, context.parent),
			canAsk: !!context.personCanAnswer && !context.parent.parentSessionId,
		});
		if (verdict.kind === "refused") throw new Error(verdict.error);
		return verdict.kind === "ask" ? { asks: model } : { model: agreed };
	}
	if (reasoning === undefined) return undefined;
	if (!context.parent.listedModelId)
		throw new Error("Your session has no model for a subagent to inherit.");
	const standard = await childModel(
		context,
		deps,
		role,
		context.parent.listedModelId,
	);
	const picked = pickSubagentReasoning({
		model: standard.model,
		reasoning,
		pool,
	});
	if (!picked.ok) throw new Error(picked.error);
	return { model: picked.model, notice: standard.notice };
}

/** The questions and messages of the chat the person reads: the root, whatever helper asks. */
async function peopleItems(deps: SubagentToolDeps, parent: AgentSessionRecord) {
	const root = parent.parentSessionId
		? (await deps.ancestors(parent.userId, parent.id)).at(-1)
		: parent;
	if (!root) throw new Error("This chat's lead could not be found.");
	return sessionItemsFromUnknown(
		await deps.itemsOfKinds(root.userId, root.id, [
			"userQuestion",
			"userMessage",
		]),
	);
}

const workerBrief = z
	.string()
	.min(1)
	.max(CHECKER_WORKER_BRIEF_MAX)
	.describe(
		"Self-contained: what to read and summarize, the copy to make, the tests and probes to write under your scratch and run, the existing tests to run, and the evidence to return. The worker sees only this.",
	);
const workerModel = z
	.enum(["cheap", "strong"])
	.optional()
	.describe(
		`"strong" runs this worker on your own model, for one hard investigation (at most ${MAX_STRONG_CHECKER_WORKERS} per check); default "cheap".`,
	);
const workerSpec = z.object({
	brief: workerBrief,
	title: z.string().min(1).max(SUBAGENT_TITLE_MAX).optional(),
	model: workerModel,
});
const workerInput = z.object({
	brief: workerBrief.optional(),
	title: z.string().min(1).max(SUBAGENT_TITLE_MAX).optional(),
	model: workerModel,
	workers: z
		.array(workerSpec)
		.min(1)
		.max(MAX_LIVE_CHECKER_WORKERS)
		.optional()
		.describe(
			`Instead of brief: start up to ${MAX_LIVE_CHECKER_WORKERS} workers at once on independent requirement groups (each its own scratch subdirectory) and wait for all their reports.`,
		),
	id: z
		.string()
		.min(1)
		.max(20)
		.optional()
		.describe(
			'A worker of yours that already reported (e.g. "1.1"): send it this brief as a follow-up; it keeps its context',
		),
});

type WorkerSpec = z.infer<typeof workerSpec>;

/**
 * checkerMode=pair: the judge's one delegation tool (src/domain/checker-pair.ts).
 * It starts read-only workers on roleModels.checkerWorker (or, for one
 * `model: "strong"` worker per check, the judge's roleModels.checker) with
 * the judge's briefs in the runtime's frame, up to MAX_LIVE_CHECKER_WORKERS
 * at once sharing the worker token budget, or briefs a worker that already
 * reported again, and waits for the reports. Workers share the VM read-only
 * as the reader user, like the judge.
 */
export function checkerWorkerTools(context: SubagentToolContext): ToolSet {
	const deps = { ...subagentToolDefaultDeps, ...context.deps };
	const { parent } = context;
	const worker = tool({
		description: `Hand reading, test writing and test runs to workers: cheaper read-only agents on this VM that see only your brief and report compact evidence (commands with exit status and output, file:line excerpts, test results). Pass brief for one worker, or workers (up to ${MAX_LIVE_CHECKER_WORKERS}) to run independent groups in parallel; waits for every report. model "strong" uses your own model for one hard investigation. Pass id with brief to brief a worker that already reported again.`,
		inputSchema: workerInput,
		execute: async (input: z.infer<typeof workerInput>) => {
			if (input.id) {
				if (!input.brief) throw new Error("A follow-up needs a brief.");
				const tree = await loadTreeFor(deps, parent);
				const target = tree.nodes.find(
					(node) => node.label === input.id && node.parentId === parent.id,
				);
				const session = tree.sessions.find((entry) => entry.id === target?.id);
				if (!target || !session?.agentBudget)
					throw new Error(
						`No worker ${input.id} of yours. Your workers: ${
							tree.nodes
								.filter((node) => node.parentId === parent.id)
								.map((node) => `${node.label} (${node.state})`)
								.join(", ") || "none"
						}.`,
					);
				await deps.message(parent, target.id, input.brief.trim(), randomUUID());
				if (target.live)
					return {
						id: target.label,
						name: target.name,
						status:
							"message queued: it is working; its report arrives as a message",
					};
				const report = await waitForReport(
					context,
					deps,
					target.id,
					session.agentBudget,
				);
				return report
					? { id: target.label, ...report }
					: {
							id: target.label,
							name: target.name,
							note: "Still running; its report will arrive as a message.",
						};
			}
			const specs: WorkerSpec[] = input.workers?.length
				? input.workers
				: input.brief
					? [{ brief: input.brief, title: input.title, model: input.model }]
					: [];
			if (!specs.length)
				throw new Error("Pass brief, workers, or id with brief.");
			const tree = await loadTreeFor(deps, parent);
			const mine = tree.nodes.filter((node) => node.parentId === parent.id);
			const live = mine.filter((node) => node.live).length;
			if (live + specs.length > MAX_LIVE_CHECKER_WORKERS)
				throw new Error(
					`At most ${MAX_LIVE_CHECKER_WORKERS} workers run at once; ${live} still running. Wait for their reports or start fewer.`,
				);
			const strongUsed = tree.sessions.filter(
				(session) =>
					session.parentSessionId === parent.id &&
					session.agentBudget?.checkerStrong,
			).length;
			const strong = specs.filter((spec) => spec.model === "strong").length;
			if (strongUsed + strong > MAX_STRONG_CHECKER_WORKERS)
				throw new Error(
					`At most ${MAX_STRONG_CHECKER_WORKERS} strong worker per check${strongUsed ? " (already used)" : ""}. Use the cheap worker with a more exact brief.`,
				);
			const workspace = await context.workspace();
			const share = live + specs.length;
			const started = [];
			for (const spec of specs) {
				const run = await spawnSubagent(
					context,
					deps,
					{
						role: "researcher",
						modelRole: checkerWorkerModelRole(spec.model),
						pair: "worker",
						workerShare: share,
						...(spec.model === "strong" ? { strongWorker: true } : {}),
						title: spec.title ?? "Checker worker",
						brief: async () => checkerWorkerBrief(spec.brief),
					},
					workspace,
				);
				started.push(run);
			}
			const labels = (await loadTreeFor(deps, parent)).nodes;
			const results = await Promise.all(
				started.map(async ({ childId, budget, model, notice }) => {
					const report = await waitForReport(context, deps, childId, budget);
					return {
						id: labels.find((node) => node.id === childId)?.label ?? "?",
						model: model.label,
						...(notice ? { modelNotice: notice } : {}),
						...(report ?? {
							note: "Still running; its report will arrive as a message.",
						}),
					};
				}),
			);
			return input.workers?.length ? { workers: results } : results[0];
		},
	});
	return { [CHECKER_WORKER_TOOL]: worker };
}

type LoadedTree = Tree & { level: number };

/**
 * agent_send to a sidekick (lead mode fusion). Stop retires it. A message
 * while it is idle starts its next round in the lead's checkout: the
 * checkout is snapshotted (the round's changes are diffed against it), the
 * round's budget starts, and the message arrives. A message while it works
 * is ordinary steering (null: the caller handles it).
 */
async function sendToSidekick(
	context: SubagentToolContext,
	deps: SubagentToolDeps,
	input: {
		readonly target: SubagentNode;
		readonly session: SubagentTreeSession & AgentSessionRecord;
		readonly state: SidekickState;
		readonly message?: string;
		readonly stop: boolean;
		readonly kind: SidekickRoundKind;
		readonly requestKey?: string;
	},
) {
	const { target, session, state } = input;
	if (input.stop) {
		const status = await deps.retireSidekick(
			context.machines,
			session,
			"stopped by Main",
		);
		if (status !== "stopping")
			return {
				id: target.label,
				name: target.name,
				status: "retired",
				note: "A new writer becomes your next writer for this chat.",
			};
		return null;
	}
	if (state.retired)
		throw new Error(
			`Writer ${target.label} is retired (${state.retired.reason}). Start a new writer, or do this yourself.`,
		);
	if (target.live) return null;
	if (!sidekickRoundsLeft(state, input.requestKey))
		throw new Error(
			`Writer ${target.label} has used all ${state.maxRounds} rounds. Take over, or stop it and start a new writer.`,
		);
	const round = state.round + 1;
	// The runtime's heading goes in front; delivery takes 8,000 characters.
	const note = sidekickRoundMessage({
		round,
		maxRounds: state.maxRounds,
		message: "",
		turnFirstRound: round,
	}).length;
	if (note + (input.message ?? "").trim().length > PEER_MESSAGE_MAX)
		throw new Error(
			`A writer round's message takes at most ${PEER_MESSAGE_MAX - note} characters; shorten it or point to a file in your checkout (the writer works in it).`,
		);
	const next = await beginRound(context, deps, {
		target,
		state,
		round,
		kind: input.kind,
		requestKey: input.requestKey,
	});
	await deps.message(
		context.parent,
		target.id,
		sidekickRoundMessage({
			round,
			maxRounds: state.maxRounds,
			message: [input.message ?? "", backgroundNote(context)]
				.filter(Boolean)
				.join("\n\n"),
			turnFirstRound: next.turnFirstRound,
			kind: input.kind,
		}),
		randomUUID(),
	);
	return {
		id: target.label,
		name: target.name,
		status: `${sidekickRoundLabel(next)} started`,
		checkout:
			"it works in your checkout now; you wait for its report, then review its changes in place",
		...(backgroundNote(context)
			? {
					backgroundCommands:
						"Your background commands are still running and may write while it works; stop them (ytimesy-job stop) if they touch its files.",
				}
			: {}),
		...(next.pendingSwitch
			? {
					model: `this round starts by compacting its context; it continues on ${next.pendingSwitch.to} (same session)`,
				}
			: {}),
		delivery: "now",
	};
}

/**
 * Starts a sidekick's next round: snapshots the lead's checkout (the
 * round's base) and saves the round's state. The lead stops writing at once.
 */
async function beginRound(
	context: SubagentToolContext,
	deps: SubagentToolDeps,
	input: {
		readonly target: SubagentNode;
		readonly state: SidekickState;
		readonly round: number;
		readonly kind: SidekickRoundKind;
		readonly requestKey?: string;
	},
) {
	context.onSidekickRound?.();
	// A write the lead started earlier in this batch finishes before the snapshot.
	await context.leadWritesSettled?.();
	const workspace = await context.workspace();
	const base = await roundBase(
		context,
		deps,
		workspace,
		input.target.label,
		input.round,
	);
	const next = beginSidekickRound(input.state, {
		now: new Date(deps.now()).toISOString(),
		steps: input.target.steps,
		tokens: input.target.subtree.budgetTokens,
		base,
		kind: input.kind,
		requestKey: input.requestKey,
	});
	await deps.saveSidekick(input.target.id, next, { clearStop: true });
	return next;
}

/** The round's start snapshot; a failed snapshot only costs the round's precise diff. */
async function roundBase(
	context: SubagentToolContext,
	deps: SubagentToolDeps,
	workspace: AgentToolWorkspace,
	label: string,
	round: number,
) {
	try {
		return await deps.markRoundStart({
			machines: context.machines,
			vm: WorkspaceId(workspace.vm),
			label,
			round,
		});
	} catch (cause) {
		console.warn("A sidekick round's start could not be snapshotted.", {
			message: cause instanceof Error ? cause.message.slice(0, 200) : "",
		});
		return undefined;
	}
}

/**
 * Lead mode fusion's first step (the fusion pattern: the user's task, then the
 * sidekick's code exploration): before the lead's first model call for a
 * user request, the harness starts an exploration round with a brief built
 * from the request. An idle sidekick from the chat's earlier requests takes
 * it as its next round; otherwise a new sidekick starts. Null when the lead
 * has a working sidekick or none can start (the lead then plans alone).
 */
export async function startHarnessExploration(
	context: SubagentToolContext,
	input: { readonly requestKey: string; readonly requestText: string },
) {
	const deps = { ...subagentToolDefaultDeps, ...context.deps };
	const { parent } = context;
	const tree = await loadTreeFor(deps, parent);
	const node = tree.nodes.find(
		(entry) =>
			entry.parentId === parent.id &&
			isActiveSidekick(
				tree.sessions.find((session) => session.id === entry.id),
			),
	);
	const brief = harnessExplorationBrief(input.requestText);
	const forked =
		!!node &&
		(await retireForkedSidekick(
			context,
			deps,
			tree.sessions.find((entry) => entry.id === node.id),
			node.live,
		));
	if (node && !forked) {
		const session = tree.sessions.find((entry) => entry.id === node.id);
		const state = sidekickState(session);
		if (!session || !state || node.live) return null;
		if (!sidekickRoundsLeft(state, input.requestKey)) return null;
		const round = state.round + 1;
		const next = await beginRound(context, deps, {
			target: node,
			state,
			round,
			kind: "explore",
			requestKey: input.requestKey,
		});
		await deps.message(
			parent,
			node.id,
			sidekickRoundMessage({
				round,
				maxRounds: state.maxRounds,
				message: [
					brief.slice(0, PEER_MESSAGE_MAX - 800),
					backgroundNote(context),
				]
					.filter(Boolean)
					.join("\n\n"),
				turnFirstRound: next.turnFirstRound,
			}),
			randomUUID(),
		);
		return { id: node.label, round };
	}
	const workspace = await context.workspace();
	const { childId } = await spawnSubagent(
		context,
		deps,
		{
			role: "writer",
			modelRole: "writer",
			title: "Explore the code for this request",
			sidekick: { kind: "explore", requestKey: input.requestKey },
			brief: async () => brief,
		},
		workspace,
	);
	const label =
		(await loadTreeFor(deps, parent)).nodes.find(
			(entry) => entry.id === childId,
		)?.label ?? "?";
	return { id: label, round: 1 };
}

async function loadTreeFor(
	deps: SubagentToolDeps,
	parent: AgentSessionRecord,
): Promise<LoadedTree> {
	const ancestors = await deps.ancestors(parent.userId, parent.id);
	const root = ancestors.at(-1) ?? parent;
	const sessions = await deps.tree(parent.userId, root.id);
	return {
		root,
		sessions,
		level: ancestors.length,
		nodes: subagentTree(root.id, sessions, deps.now()).nodes,
	};
}

/**
 * A parent's starts under way, in the order they began. Those of one step load
 * the tree at the same moment; counting only what it held, all of them passed
 * the limit (eight of four, 2026-12-29).
 */
type ChildStart = { childId?: string; failed?: true };
const startsUnderWay = new Map<string, Set<ChildStart>>();

type SpawnInput = {
	readonly role: SubagentRole;
	/** Which roleModels entry applies (the judge is a reviewer with its own entry). */
	readonly modelRole: ModelRole;
	/** The lead's explicit model (subagentModel=on): overrides roleModels for this child only. */
	readonly choice?: { model: ResolvedChildModel; notice?: string };
	/** The lead asked for a writer isolated on its own machine. */
	readonly separateMachine?: boolean;
	readonly title: string;
	readonly brief: (tree: LoadedTree) => Promise<string>;
	readonly cap?: Partial<SubagentBudget>;
	/**
	 * checkerMode=pair: the checker is the pair's judge, or the reader is
	 * its worker (whose budget comes from checkerWorkerBudget).
	 */
	readonly pair?: "judge" | "worker";
	/** checkerMode=pair: workers sharing the worker token budget. */
	readonly workerShare?: number;
	/** checkerMode=pair: a worker on the judge's model (`model: "strong"`). */
	readonly strongWorker?: true;
	/** Lead mode fusion: a writer that persists across rounds, and its first round. */
	readonly sidekick?: {
		readonly kind: SidekickRoundKind;
		readonly requestKey?: string;
	};
};

/**
 * Admission, placement and start of one child: the agent tool's path, and
 * the runtime's for children it starts itself (the attempt loop's checker
 * and judge). `cap` lowers the admitted budget, never raises it.
 */
async function spawnSubagent(
	context: SubagentToolContext,
	deps: SubagentToolDeps,
	input: SpawnInput,
	workspace: AgentToolWorkspace,
) {
	const starts = startsUnderWay.get(context.parent.id) ?? new Set();
	startsUnderWay.set(context.parent.id, starts);
	const start: ChildStart = {};
	const earlier = [...starts];
	starts.add(start);
	try {
		return await spawnAfter(context, deps, input, workspace, earlier, start);
	} catch (cause) {
		if (!start.childId) start.failed = true;
		throw cause;
	} finally {
		starts.delete(start);
		if (!starts.size && startsUnderWay.get(context.parent.id) === starts)
			startsUnderWay.delete(context.parent.id);
	}
}

async function spawnAfter(
	context: SubagentToolContext,
	deps: SubagentToolDeps,
	input: SpawnInput,
	workspace: AgentToolWorkspace,
	/** This parent's starts that began before this one. */
	earlier: readonly ChildStart[],
	start: ChildStart,
) {
	const { parent } = context;
	const { role } = input;
	if (!parent.listedModelId)
		throw new Error("Your session has no model for a subagent to inherit.");
	// A child is new work: no session, fork or turn starts past the limit.
	await deps.usageWindowsOpen(parent.userId);
	const { model, notice } =
		input.choice ??
		(await childModel(context, deps, input.modelRole, parent.listedModelId));
	const tree = await loadTreeFor(deps, parent);
	const own = tree.nodes.find((node) => node.id === parent.id);
	const parentRemaining = own ? subagentNodeRemaining(own) : builderRemaining();
	const inTree = new Set(tree.sessions.map((session) => session.id));
	const starting = earlier.filter(
		(other) => !other.failed && !(other.childId && inTree.has(other.childId)),
	).length;
	const admission = subagentAdmission({
		parentLevel: tree.level,
		liveChildrenOfParent:
			tree.nodes.filter((node) => node.parentId === parent.id && node.live)
				.length + starting,
		liveInTree: tree.nodes.filter((node) => node.live).length + starting,
		parentRemaining: parentRemaining ?? builderRemaining(),
		sharedMachine:
			context.helperMachine === "worktree" &&
			!isComputerWorkspace(String(workspace.vm)),
	});
	if (!admission.admitted) throw new Error(admission.reason);
	const admitted =
		input.pair === "worker"
			? workerBudget(
					parent,
					admission.level,
					parentRemaining,
					input.workerShare,
				)
			: admission.budget;
	// With no level of its own, a helper on its parent's model runs at the parent's.
	const reasoning =
		model.reasoning ??
		(model.listedModelId === parent.listedModelId
			? context.parentReasoning
			: undefined);
	let budget: SubagentBudget = {
		steps: Math.min(admitted.steps, input.cap?.steps ?? Infinity),
		minutes: Math.min(admitted.minutes, input.cap?.minutes ?? Infinity),
		tokens: Math.min(admitted.tokens, input.cap?.tokens ?? Infinity),
		// Counted in the builder's tokens: a cheaper child's tokens weigh less.
		...(tree.root.listedModelId ? { priceBasis: tree.root.listedModelId } : {}),
		...(reasoning ? { reasoning } : {}),
		...(input.pair ? { checkerPair: input.pair } : {}),
		...(input.strongWorker ? { checkerStrong: true as const } : {}),
	};
	const brief = [
		await input.brief(tree),
		input.sidekick ? backgroundNote(context) : "",
	]
		.filter(Boolean)
		.join("\n\n");
	// Lead mode fusion's sidekick works in the lead's own checkout.
	const worktree =
		role === "writer" && !input.sidekick
			? await shareMachine(
					context,
					deps,
					workspace,
					tree,
					input.separateMachine === true,
				)
			: null;
	const placement: SubagentPlacement = input.sidekick
		? "shared-writer"
		: worktree
			? "worktree"
			: subagentPlacement(role);
	if (input.sidekick) {
		context.onSidekickRound?.();
		await context.leadWritesSettled?.();
	}
	const child = await deps
		.openTask({
			userId: parent.userId,
			projectId: parent.projectId,
			parentSessionId: parent.id,
			title: input.title,
			harness: model.harness,
			modelId: model.listedModelId,
			prompt: brief,
			placement: placement === "fork" ? "fresh" : "shared",
			access: placement === "shared-read-only" ? "read_only" : "read_write",
			...(placement === "shared-writer" ? { sharedWriter: true } : {}),
			...(worktree ? { worktreeWriter: true } : {}),
		})
		.catch(async (cause) => {
			await worktree?.discard();
			throw cause;
		});
	const childId = child.id;
	start.childId = childId;
	const startScope = {
		userId: parent.userId,
		projectId: parent.projectId,
		sessionId: parent.id,
		harnessId: parent.harness,
		createNew: false,
	};
	// Retried attempts reuse this one child row and whatever an earlier attempt
	// already finished: the spec, the fork VM, the saved fork record.
	let specSaved = false;
	let fork: Awaited<ReturnType<typeof deps.fork>> | undefined;
	let forkRecorded = false;
	let stage: SubagentStartStage = "save-spec";
	let lastFailure: SubagentStartError | undefined;
	let made = 0;
	for (let attempt = 1; attempt <= SUBAGENT_START_ATTEMPTS; attempt++) {
		made = attempt;
		try {
			if (!specSaved) {
				stage = "save-spec";
				if (input.sidekick)
					budget = {
						...budget,
						sidekick: newSidekickState(
							budget,
							new Date(deps.now()).toISOString(),
							{
								...input.sidekick,
								model: model.listedModelId,
								pair: fusionPairProfile(
									parent.listedModelId,
									model.listedModelId,
								),
							},
						),
					};
				await deps.saveSpec(parent.userId, childId, { role, budget });
				// Round 1's base: the lead's checkout before the sidekick starts.
				if (budget.sidekick) {
					const label = (await loadTreeFor(deps, parent)).nodes.find(
						(node) => node.id === childId,
					)?.label;
					const base = label
						? await roundBase(context, deps, workspace, label, 1)
						: undefined;
					if (base) {
						const sidekick: SidekickState = {
							...budget.sidekick,
							rounds: budget.sidekick.rounds.map((round) =>
								round.n === 1 ? { ...round, base } : round,
							),
						};
						budget = { ...budget, sidekick };
						await deps.saveSidekick(childId, sidekick);
					}
				}
				specSaved = true;
			}
			if (placement === "fork") {
				if (!fork) {
					stage = "fork";
					fork = await deps.fork({
						machines: context.machines,
						parentVm: workspace.vm,
						slug: agentSessionMachineSlug(childId),
					});
				}
				if (!forkRecorded) {
					stage = "fork";
					await deps.saveProviderRef(childId, fork.vm);
					await deps.mergeFork(childId, {
						vmId: fork.vm,
						sourceVmId: workspace.vm,
						forkMs: fork.forkMs,
						bootedAt: new Date(deps.now()).toISOString(),
						base: fork.base,
						parentHead: fork.parentHead,
					});
					forkRecorded = true;
				}
			}
			if (worktree && !forkRecorded) {
				stage = "fork";
				await deps.saveProviderRef(childId, workspace.vm);
				await deps.mergeFork(childId, {
					vmId: workspace.vm,
					sourceVmId: workspace.vm,
					forkMs: worktree.ms,
					bootedAt: new Date(deps.now()).toISOString(),
					...worktree.made,
				});
				worktree.recorded();
				forkRecorded = true;
			}
			// A worktree writer's reader looks at that writer's files.
			if (
				placement === "shared-read-only" &&
				parent.agentFork?.worktree &&
				!forkRecorded
			) {
				stage = "fork";
				await deps.mergeFork(childId, { worktree: parent.agentFork.worktree });
				forkRecorded = true;
			}
			stage = "reserve";
			await deps.start(
				startScope,
				childId,
				model.reasoning ? { reasoning: model.reasoning } : undefined,
			);
			return { childId, budget, placement, model, notice };
		} catch (cause) {
			const failure = startStageError(stage, cause);
			lastFailure = failure;
			deps.logStartFailure({
				stage: failure.stage,
				retryable: failure.retryable,
				cause: failure.causeMessage,
				attempt,
			});
			// Release a half-started reservation so the next attempt reserves the
			// same row again; when a turn is already queued the send got through.
			let released = true;
			if (
				failure.stage === "enqueue-first-turn" ||
				failure.stage === "reserve"
			) {
				released = await deps
					.releaseStart(parent.userId, parent.projectId, childId)
					.catch(() => false);
				if (!released && failure.stage === "enqueue-first-turn")
					return { childId, budget, placement, model, notice };
			}
			const last = attempt === SUBAGENT_START_ATTEMPTS;
			if (!failure.retryable || last || context.signal.aborted || !released) {
				// Nothing ran there (a turn that may be queued keeps its folder).
				if (released) await worktree?.discard();
				break;
			}
			await deps.sleep(
				SUBAGENT_START_BACKOFF_MS[attempt - 1] as number,
				context.signal,
			);
		}
	}
	const failure = lastFailure as SubagentStartError;
	// Stopped is not failed: its row is already at rest, and its folder goes as
	// any stopped writer's does.
	if (failure.causeMessage !== HELPER_LEAD_STOPPED)
		await deps.markFailed(childId).catch(() => {});
	const original = failure.causeMessage;
	throw new SubagentStartRefused(
		failure.retryable
			? couldntStartMessage(failure.stage, original, made)
			: original && !hasInternalFailureText(original)
				? original
				: `${COULDNT_START_PREFIX} (${plainStartReason(failure.stage, original)}). Nothing was changed.`,
		failure.stage,
		failure.retryable,
	);
}

/** Stopped writers whose folder is being released: writers started together do it once. */
const releasingStopped = new Set<string>();

/**
 * The caller's own writers stopped a while ago give their folders back before
 * another starts. Here, in the lead's live turn, because a stopped turn is
 * refused at once and its machine may sleep later. Never holds up the start.
 */
async function releaseStoppedWriters(
	context: SubagentToolContext,
	deps: SubagentToolDeps,
	{ vm, machines, cwd }: AgentToolWorkspace,
	tree: LoadedTree,
) {
	const before = deps.now() - STOPPED_WORKTREE_MINUTES * 60_000;
	const stopped = (sessions: readonly SubagentTreeSession[], id: string) =>
		sessions.some(
			(session) =>
				session.id === id &&
				// A stop is the one end that leaves a writer idle: a finished or
				// failed one reported, and its folder went with the report.
				session.turnStatus === "idle" &&
				!sessions.some(
					(child) =>
						child.parentSessionId === id && child.turnStatus === "running",
				),
		);
	for (const session of tree.sessions) {
		const { id, agentFork: fork } = session;
		if (
			session.parentSessionId !== context.parent.id ||
			session.agentRole !== "writer" ||
			!fork?.worktree ||
			Date.parse(session.updatedAt) > before ||
			!stopped(tree.sessions, id) ||
			releasingStopped.has(id)
		)
			continue;
		const label = tree.nodes.find((node) => node.id === id)?.label;
		if (!label) continue;
		releasingStopped.add(id);
		await releaseStoppedWriter({
			machines,
			vm,
			label,
			fork,
			parentCwd: cwd,
			save: (fields) => deps.mergeFork(id, fields),
			stillStopped: async () =>
				stopped((await loadTreeFor(deps, context.parent)).sessions, id),
		})
			.catch((cause: unknown) => {
				console.warn("A stopped helper's worktree was kept.", {
					message: cause instanceof Error ? cause.message.slice(0, 200) : "",
				});
			})
			.finally(() => releasingStopped.delete(id));
	}
}

/** Writers whose worktree is being made, by machine: not in the tree yet. */
const startingOnMachine = new Map<string, number>();

/**
 * helperMachine=worktree: a new writer's worktree on its parent's machine, or
 * null when it gets a machine of its own. Whatever goes wrong here falls back
 * to that, except for a writer's own writer: a copy of the machine would hold
 * the root chat's checkout, not its parent's.
 */
async function shareMachine(
	context: SubagentToolContext,
	deps: SubagentToolDeps,
	workspace: AgentToolWorkspace,
	tree: LoadedTree,
	separate: boolean,
) {
	const { vm, machines, cwd } = workspace;
	if (context.helperMachine !== "worktree" || isComputerWorkspace(String(vm)))
		return null;
	await releaseStoppedWriters(context, deps, workspace, tree);
	const live = new Set(
		tree.nodes.filter((node) => node.live).map((node) => node.id),
	);
	const writers = tree.sessions.filter(
		(session) =>
			session.agentRole === "writer" &&
			session.agentFork?.worktree &&
			// The caller's own are here even when the machine's id changed since.
			(session.agentFork.vmId === vm ||
				session.parentSessionId === context.parent.id) &&
			live.has(session.id) &&
			// The caller itself waits while its writer works.
			session.id !== context.parent.id,
	).length;
	const started = Date.now();
	const starting = startingOnMachine.get(vm) ?? 0;
	startingOnMachine.set(vm, starting + 1);
	let counted = true;
	const recorded = () => {
		if (!counted) return;
		counted = false;
		const left = (startingOnMachine.get(vm) ?? 1) - 1;
		if (left > 0) startingOnMachine.set(vm, left);
		else startingOnMachine.delete(vm);
	};
	let reason: string | null = separate ? "asked" : null;
	try {
		if (!reason) {
			const probe = parseSharedMachineProbe(
				(await machines.exec(vm, SHARED_MACHINE_PROBE, 15_000)).stdout,
			);
			await clearUnrecordedWorktrees({
				machines,
				vm,
				cwd,
				ids: unrecordedWorktrees(
					probe.oldFolders,
					tree.sessions.map((session) => session.agentFork?.worktree),
				),
			}).catch(() => {});
			reason = sharedMachineRefusal({ ...probe, writers, starting });
		}
		if (!reason) {
			const made = await addWriterWorktree({ machines, vm, cwd });
			if (!("refused" in made)) {
				const ms = Date.now() - started;
				console.info("helper.machine", { placement: "worktree", ms });
				return {
					made,
					ms,
					recorded,
					discard: async () => {
						recorded();
						await removeWriterWorktree({
							machines,
							vm,
							worktree: made.worktree,
							branch: made.branch,
							keepBranch: false,
						}).catch(() => {});
					},
				};
			}
			reason = made.refused;
		}
	} catch (cause) {
		if (context.signal.aborted) {
			// Stopped meanwhile: nothing may start elsewhere either. A folder the
			// machine still made is cleared by a later start.
			recorded();
			throw cause;
		}
		reason = "failed";
		console.warn("A writer could not share its parent's machine.", {
			message: cause instanceof Error ? cause.message.slice(0, 300) : "",
		});
	}
	recorded();
	console.info("helper.machine", { placement: "fork", reason });
	if (context.parent.agentFork?.worktree)
		throw new Error(
			`A writer you start works on this machine beside you, and it cannot now (${reason}). Do this work yourself.`,
		);
	return null;
}

/**
 * checkerMode=pair: a worker's budget, most of its judge's remaining time
 * (the judge waits for it) less the judge's time to write its verdict.
 */
function workerBudget(
	judge: AgentSessionRecord,
	level: number,
	judgeRemaining: SubagentRemaining | null | undefined,
	share?: number,
) {
	const judgeMinutes = judge.agentBudget?.minutes;
	const budget = checkerWorkerBudget({
		level,
		judgeRemaining: judgeRemaining ?? builderRemaining(),
		judgeWrapUpMinutes: judgeMinutes
			? checkerWrapUpLeadMs(judgeMinutes * 60_000) / 60_000
			: 0,
		...(share ? { share } : {}),
	});
	if (!budget)
		throw new Error(
			"Too little of your time or budget is left for a worker. Do this work yourself.",
		);
	return budget;
}

/**
 * The child's model: its role's entry in roleModels when the user can use
 * that route (an API child under a Codex builder and the reverse are both
 * fine), else the parent's, with a notice when an entry was set but unusable.
 */
async function childModel(
	context: SubagentToolContext,
	deps: SubagentToolDeps,
	role: ModelRole,
	parentModel: string,
): Promise<{ model: ResolvedChildModel; notice?: string }> {
	const inherited: ResolvedChildModel = {
		harness: context.parent.harness,
		listedModelId: parentModel,
		label: parentModel,
	};
	if (!roleModelFor(context.roleModels, role)) return { model: inherited };
	let connections: readonly FailoverConnection[];
	try {
		connections = await deps.routes(context.parent.userId);
	} catch {
		return {
			model: inherited,
			notice: `Could not list this account's model routes; this ${role} runs on the parent's model ${parentModel}.`,
		};
	}
	const resolved = resolveRoleModel({
		role,
		roleModels: context.roleModels,
		connections,
		parentModel,
		parentEffort: context.parentReasoning,
	});
	if (resolved.kind === "inherit") return { model: inherited };
	if (resolved.kind === "fallback")
		return { model: inherited, notice: resolved.notice };
	return { model: resolved.model, notice: resolved.notice };
}

/**
 * Starts a read-only subagent with a brief the runtime wrote (the builder never
 * adds to it): the attempt loop's checker and tiebreak judge. Its report is
 * taken by the runtime, not delivered to the builder.
 */
export async function startRuntimeSubagent(
	context: SubagentToolContext,
	input: {
		readonly role: "checker" | "reviewer";
		/** The roleModels entry to use; the role's own by default (the tiebreak judge passes "judge"). */
		readonly modelRole?: ModelRole;
		readonly title: string;
		readonly brief: string;
		readonly cap?: Partial<SubagentBudget>;
		/** checkerMode=pair: the checker is a judge with the worker tool. */
		readonly pair?: boolean;
	},
) {
	const deps = { ...subagentToolDefaultDeps, ...context.deps };
	const workspace = await context.workspace();
	const { childId, budget, model, notice } = await spawnSubagent(
		context,
		deps,
		{
			role: input.role,
			modelRole: input.modelRole ?? input.role,
			title: input.title.slice(0, SUBAGENT_TITLE_MAX),
			brief: async () => input.brief,
			cap: input.cap,
			...(input.pair && input.role === "checker"
				? { pair: "judge" as const }
				: {}),
		},
		workspace,
	);
	return {
		sessionId: childId,
		budget,
		model: {
			harness: model.harness,
			modelId: model.listedModelId,
			...(model.reasoning ? { reasoning: model.reasoning } : {}),
		},
		...(notice ? { notice } : {}),
	};
}

/** What the agent tool reports: tokens in the child's own model when it is priced differently. */
function publicBudget(budget: SubagentBudget, childModelId: string) {
	const weight = budgetTokenWeight(childModelId, budget.priceBasis);
	return {
		steps: budget.steps,
		minutes: budget.minutes,
		tokens: Math.floor(budget.tokens / weight),
	};
}

async function checkerBriefFor(
	context: SubagentToolContext,
	root: Tree["root"],
	workspace: AgentToolWorkspace,
) {
	// The root's user messages: held, else read alone (not the transcript).
	const userMessages =
		root.items === null || root.items === undefined
			? await (
					context.deps?.itemsOfKinds ?? subagentToolDefaultDeps.itemsOfKinds
				)(root.userId, root.id, ["userMessage"])
			: root.items;
	const taskText = latestUserRequestText(sessionItemsFromUnknown(userMessages));
	if (!taskText.trim())
		throw new Error("There is no user task for a checker to check.");
	const status = await context.machines.exec(
		WorkspaceId(workspace.vm),
		`git -C ${posixShellQuoted(workspace.cwd)} status --porcelain=v1 --untracked-files=all`,
		30_000,
	);
	const changedFiles = status.stdout
		.split("\n")
		.map((line) => line.slice(3).trim())
		.filter(Boolean);
	return independentReviewBrief({
		taskText,
		checkout: workspace.cwd,
		changedFiles,
		scratch: "$HOME",
		rigor: context.rigor,
		pair: context.checkerMode === "pair",
	});
}

async function waitForReport(
	context: SubagentToolContext,
	deps: SubagentToolDeps,
	childId: string,
	budget: SubagentBudget,
) {
	const deadline = Math.min(
		deps.now() + Math.min(MAX_WAIT_MS, budget.minutes * 60_000),
		context.waitDeadlineAt ?? Number.POSITIVE_INFINITY,
	);
	while (deps.now() < deadline && !context.signal.aborted) {
		const taken = await deps.takeReport(childId);
		if (taken) return { outcome: taken.outcome, report: taken.report };
		await deps.sleep(WAIT_POLL_MS, context.signal);
	}
	return null;
}
