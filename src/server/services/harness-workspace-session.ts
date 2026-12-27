import { Effect } from "effect";
import type { AgentProviderId } from "#/domain/agent-provider";
import { runtimeHandoffPrompt } from "#/domain/api-conversation";
import { parseLocalRouteId } from "#/domain/local-route";
import type {
	IncomingAttachment,
	MessageAttachment,
} from "#/domain/message-attachment";
import { harnessForModelId } from "#/domain/model-harness";
import { publicFailureMessage } from "#/domain/project-workspace";
import type { MergedQueuedTurn } from "#/domain/queued-merge";
import {
	type MessageSender,
	sessionItemsFromUnknown,
} from "#/domain/session-item";
import { startStageError } from "#/domain/subagent-start";
import {
	type AgentSessionRecord,
	agentSessionForOwner,
	agentSessionMetadataForOwner,
	claimChatForSend,
	descendantAgentSessionMetadata,
	releaseChatClaim,
	releasingChatClaimOnFailure,
	selectAgentSessionHarness,
} from "#/server/adapters/agent-sessions";
import { warmCodexSubscriptionCatalog } from "../adapters/codex-subscription";
import { endHelperWaits } from "../adapters/helper-waits";
import { prepareAgentTaskStart } from "./agent-session-machine";
import {
	readApiWorkspaceSession,
	sendApiWorkspaceTask,
	stopApiWorkspaceTask,
} from "./api-workspace-session";
import {
	connectSubscriptionSession,
	readSubscriptionLoginSession,
	sendSubscriptionTask,
	stopSubscriptionTask,
} from "./codex-subscription-session";
import {
	type CodexSessionScope,
	emptyCodexSession,
	type PublicCodexSession,
} from "./codex-workspace-session";
import { commitChatBranchForSubmission } from "./session-branch";
import { timed } from "./step-timing";
import type { WorkspaceMachines } from "./workspace-machines";

export type HarnessSessionScope = CodexSessionScope & {
	readonly harnessId: AgentProviderId;
};

type PublicHarnessSession = PublicCodexSession;

/** Starts a subagent row that subagent-tools opened (docs/subagents.md). */
export function startPreparedAgentTask(
	scope: HarnessSessionScope,
	taskSessionId: string,
	/** The first turn's reasoning effort (a role model's); the route default when unset. */
	options?: { readonly reasoning?: string },
): Effect.Effect<{ id: string; machineId: string | null }, unknown> {
	return Effect.gen(function* () {
		if (!scope.projectId) throw new Error("The project is not available.");
		// Every promise on this path carries its stage and the original error
		// (the unmapped form reports only Effect's "unknown error" text).
		const { task } = yield* Effect.tryPromise({
			try: () =>
				prepareAgentTaskStart({
					userId: scope.userId,
					projectId: scope.projectId as string,
					taskSessionId,
				}),
			catch: (cause) => startStageError("reserve", cause),
		});
		if (!task.taskPrompt || !task.listedModelId)
			throw new Error("The subagent is missing its brief or model.");
		const send =
			task.harness === "api" ? sendApiWorkspaceTask : sendSubscriptionTask;
		yield* Effect.tryPromise({
			try: () =>
				send(
					taskScope(scope, task),
					{
						text: task.taskPrompt as string,
						modelId: task.listedModelId as string,
						...(options?.reasoning ? { variant: options.reasoning } : {}),
					},
					true,
				),
			catch: (cause) => startStageError("enqueue-first-turn", cause),
		});
		// A failure leaves the row reserved: subagent-tools releases it for a
		// retry (releaseAgentTaskStart) or marks it failed.
		return { id: task.id, machineId: task.providerRef };
	});
}

export function emptyHarnessSession(
	snapshotAvailable = false,
): PublicHarnessSession {
	return emptyCodexSession(snapshotAvailable);
}

/** The stored transcript and connection; reading never starts a VM. */
export function readHarnessWorkspaceSession(
	scope: HarnessSessionScope,
	/** The chat as the caller read it (by id, for this user), or is reading it. */
	read?: AgentSessionRecord | Promise<AgentSessionRecord | null>,
): Effect.Effect<PublicHarnessSession> {
	return Effect.promise(() =>
		scope.harnessId === "codex"
			? readSubscriptionLoginSession(scope, read)
			: readApiWorkspaceSession(scope, read),
	);
}

/** Connect: API models read their connection; Codex starts a ChatGPT sign-in when needed. */
export function connectHarnessWorkspaceSession(
	scope: HarnessSessionScope,
): Effect.Effect<PublicHarnessSession> {
	return Effect.promise(() =>
		scope.harnessId === "api"
			? readApiWorkspaceSession(scope)
			: connectSubscriptionSession(scope),
	);
}

/** `_machines` is unused; it stays so the evaluation harness's call shape is unchanged. */
export function sendHarnessWorkspaceTask(
	_machines: WorkspaceMachines,
	requestedScope: HarnessSessionScope,
	input: {
		readonly text: string;
		readonly modelId: string;
		readonly variant?: string;
		readonly fast?: boolean;
		/** API-key models only; Codex uses `fast`. */
		readonly speed?: "standard" | "fast" | "ultrafast";
		/** The route's alternate context window (context-window-option.ts). */
		readonly alternateContext?: boolean;
		readonly runtimeText?: string;
		/**
		 * Waiting messages delivered with this one as a single turn: their own
		 * bubbles come first, and the model reads `modelText` for all of them.
		 */
		readonly merged?: MergedQueuedTurn;
		/** A runtime-switch envelope, used only when no structured history carries over. */
		readonly runtimeHandoff?: string;
		readonly idempotencyKey?: string;
		readonly approvesPlan?: boolean;
		/** Who wrote the message (session-item.ts MessageSender). */
		readonly sentBy?: MessageSender;
		readonly attachments?: readonly IncomingAttachment[];
		/** Files a queued message already put in private storage. */
		readonly storedAttachments?: readonly MessageAttachment[];
		/** Continue this turn on a fallback route the user approved (`<connection>|<model>`). */
		readonly continueOn?: string;
		/** The branch a new chat starts from (its first send only). */
		readonly baseBranch?: string;
		/** A project setup request (its first send only). */
		readonly environmentSetup?: boolean;
		/** A new local chat's computer and folder (docs/local-execution.md). */
		readonly localPlace?: {
			readonly deviceId: string;
			readonly folder: string;
		};
	},
	/** The chat as the caller just read it (by id, for this user), saving a read. */
	known?: AgentSessionRecord | null,
): Effect.Effect<PublicHarnessSession> {
	// The model decides the runtime: a thread whose model was changed to one on
	// the other runtime (the Super agent's set_thread_model) keeps its recorded
	// harness until this send, and every sender (a wake, an answered question, a
	// retry) passes that harness along with the thread's model.
	const modelHarness = harnessForModelId(input.modelId);
	const scope =
		modelHarness && modelHarness !== requestedScope.harnessId
			? { ...requestedScope, harnessId: modelHarness }
			: requestedScope;
	if (
		scope.harnessId !== "api" &&
		input.runtimeText === undefined &&
		scope.sessionId
	) {
		let claimed = false;
		// The plan's model catalog (a ChatGPT request, often uncached on a new
		// Worker isolate) loads beside the claim and branch commit; the view
		// below awaits the same load.
		warmCodexSubscriptionCatalog(scope.userId);
		return Effect.gen(function* () {
			const previous =
				known?.id === scope.sessionId
					? known
					: yield* Effect.tryPromise(() =>
							// The row only: its `items` is null (the send holds no
							// transcript), as commitChatBranchForSubmission expects.
							timed(
								"send:chat",
								() =>
									agentSessionMetadataForOwner(
										scope.userId,
										scope.sessionId as string,
									) as Promise<AgentSessionRecord | null>,
							),
						);
			const switching = previous && previous.harness !== scope.harnessId;
			if (switching && previous.turnStatus === "running")
				throw new Error("Stop the active turn before switching runtimes.");
			// Claimed before the commit and file uploads, so New chat can't reuse it.
			claimed = yield* Effect.tryPromise(() =>
				timed("send:claim", () =>
					claimChatForSend(scope.userId, scope.sessionId as string, input.text),
				),
			);
			// The chat as read above (the claim only titled it), then as each
			// write below leaves it: the send reads it no further.
			let current = previous;
			if (scope.projectId)
				current = yield* Effect.tryPromise(() =>
					timed("send:branch", () =>
						commitChatBranchForSubmission({
							userId: scope.userId,
							projectId: scope.projectId as string,
							sessionId: scope.sessionId as string,
							text: input.text,
							session: previous,
							baseBranch: input.baseBranch,
							environmentSetup: input.environmentSetup,
						}),
					),
				);
			// The envelope repeats the transcript; the send uses it only when the
			// last turn left no structured history to continue from.
			// Read only when the runtime switches (rare): an ordinary send never
			// reads the transcript, and the one the caller holds is used as is.
			const handoffItems =
				switching && !Array.isArray(previous.items)
					? (yield* Effect.tryPromise(() =>
							agentSessionForOwner(scope.userId, previous.id),
						))?.items
					: previous?.items;
			const runtimeHandoff = switching
				? runtimeHandoffPrompt(
						sessionItemsFromUnknown(handoffItems),
						input.text,
					)
				: undefined;
			if (switching)
				current = yield* Effect.tryPromise(() =>
					selectAgentSessionHarness(
						scope.userId,
						previous.projectId,
						previous.id,
						scope.harnessId,
						input.modelId,
					),
				);
			const read = current ?? undefined;
			return yield* Effect.promise(() =>
				sendSubscriptionTask(
					scope,
					{
						...input,
						runtimeText: input.merged?.modelText ?? input.text,
						...(runtimeHandoff ? { runtimeHandoff } : {}),
					},
					false,
					read,
				),
			);
		}).pipe(
			// A rejected first send hands its chat back for New chat to reuse.
			Effect.tapCause(() =>
				claimed
					? Effect.promise(() =>
							releaseChatClaim(
								scope.userId,
								scope.sessionId as string,
								input.text,
							).catch(() => undefined),
						)
					: Effect.void,
			),
			Effect.catch((cause) =>
				Effect.succeed({
					...emptyHarnessSession(),
					connection: {
						status: "failed" as const,
						provider: scope.harnessId,
						message: publicFailureMessage(cause),
					},
				}),
			),
		);
	}
	if (scope.harnessId === "api")
		return Effect.promise(async () => {
			const sessionId = scope.sessionId;
			if (!sessionId) return sendApiWorkspaceTask(scope, input);
			// The send continues from the chat the branch commit read (or wrote).
			// A local chat's branch is made on the user's computer, in its worktree.
			const send = async () =>
				sendApiWorkspaceTask(
					scope,
					input,
					false,
					scope.projectId && !parseLocalRouteId(input.modelId)
						? await commitChatBranchForSubmission({
								userId: scope.userId,
								projectId: scope.projectId,
								sessionId,
								text: input.text,
								baseBranch: input.baseBranch,
								environmentSetup: input.environmentSetup,
							})
						: undefined,
				);
			return (await claimChatForSend(scope.userId, sessionId, input.text))
				? releasingChatClaimOnFailure(scope.userId, sessionId, input.text, send)
				: send();
		});
	return Effect.promise(() => sendSubscriptionTask(scope, input));
}

function taskScope(
	scope: HarnessSessionScope,
	task: Pick<AgentSessionRecord, "id" | "harness">,
): HarnessSessionScope {
	return {
		userId: scope.userId,
		projectId: scope.projectId,
		sessionId: task.id,
		harnessId: task.harness,
		createNew: false,
	};
}

export type StopOptions = {
	/** A lead cuts its helper's turn short to tell it something: it waits on for what it waited for. */
	readonly interrupting?: boolean;
};

export function stopHarnessWorkspaceTurn(
	scope: HarnessSessionScope,
	options: StopOptions = {},
): Effect.Effect<void> {
	return Effect.promise(async () => {
		await (scope.harnessId === "api"
			? stopApiWorkspaceTask(scope)
			: stopSubscriptionTask(scope));
		if (scope.sessionId)
			await endStoppedWaits(scope.userId, scope.sessionId, options);
	});
}

/** Stop on a chat ends what its helpers wait for, and on a helper its own; the chat's own waits stay, each with its Cancel. */
async function endStoppedWaits(
	userId: string,
	sessionId: string,
	options: StopOptions,
) {
	const [stopped, below] = await Promise.all([
		agentSessionMetadataForOwner(userId, sessionId),
		descendantAgentSessionMetadata(userId, sessionId),
	]);
	const own = stopped && !options.interrupting ? [stopped] : [];
	await endHelperWaits(
		userId,
		[...own, ...below]
			.filter((session) => session.agentRole)
			.map((session) => session.id),
		Date.now(),
	);
}
