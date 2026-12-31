import type { AgentProviderId } from "#/domain/agent-provider";
import {
	agentSessionMachineSlug,
	copiedSessionScratchResetCommands,
	nextAgentSessionMachineSlug,
	projectEnvironmentSnapshotSlug,
	type SessionMachinePlan,
	sessionMachinePlan,
	sessionMachineRefsToDestroy,
	shouldResealProjectSnapshotAfterCopyFailure,
	workspaceCopyCapacityRetryDelaysMs,
} from "#/domain/agent-session";
import type { AgentTaskAccess, AgentTaskPlacement } from "#/domain/agent-task";
import { isEc2TemplateRef } from "#/domain/ec2-template";
import { failureMessage, workspaceLooksGone } from "#/domain/failure-message";
import { AuthSnapshotId, WorkspaceId } from "#/domain/ids";
import { listedModelPreferenceFromSessions } from "#/domain/listed-model";
import {
	MACHINE_START_OVERLOAD_ABANDON_WINDOW_MS,
	machineStartAbandoned,
} from "#/domain/machine-replacement";
import type { MachineSizeId } from "#/domain/machine-size";
import { projectCheckoutPath } from "#/domain/project-checkout";
import { projectFolderName } from "#/domain/projects";
import { sessionTitleFromText } from "#/domain/session-item";
import { sharesParentMachine } from "#/domain/subagent";
import {
	TEMPLATE_REBUILDING_DETAIL,
	TEMPLATE_REBUILDING_MESSAGE,
} from "#/domain/template-rebuild";
import {
	type AgentSessionRecord,
	agentSessionMetadataForOwner,
	childAgentSession,
	deleteAgentSessionForOwner,
	descendantAgentSessionMetadata,
	insertAgentSession,
	latestAgentSessionMetadata,
	listAgentSessions,
	listedModelBlockItemsForOwner,
	moveAgentSessionToFreestyle,
	providerRefsHeldOutside,
	reusableEmptyChat,
	saveAgentSessionProviderRef,
	selectAgentSessionHarness,
	swapAgentSessionProviderRef,
} from "#/server/adapters/agent-sessions";
import { projectMachineSize } from "#/server/adapters/project-machine-size";
import { projectNetworkPolicy } from "#/server/adapters/project-network-policy";
import {
	saveTemplateSnapshot,
	workspaceForProject,
} from "#/server/adapters/workspaces";
import { chatCleanupTargets } from "../adapters/account-deletion";
import { reserveAgentTaskStart } from "../adapters/agent-capacity";
import {
	checkpointForSession,
	isCheckpointOf,
} from "../adapters/checkpoints/records";
import {
	checkpointStorageConfigured,
	removeChatObjects,
} from "../adapters/checkpoints/storage";
import { conversationForkPending } from "../adapters/conversation-fork";
import {
	liveEc2WorkInProgress,
	recreateLostEc2Workspace,
	restoreEc2WorkInProgressOnFreestyle,
} from "../adapters/ec2-workspace/work-in-progress";
import { PROJECT_CWD_PATH } from "../adapters/freestyle/clone-project";
import {
	freestyleRunningCapRefusal,
	machineBudgetSpent,
	machineStartOverloaded,
	machineStartUnstartable,
} from "../adapters/freestyle/machine-failure";
import { freestyleStorageRefusal } from "../adapters/freestyle/storage-guard";
import { recordInterruption } from "../adapters/interruption-events";
import { inheritDevicePlacement } from "../adapters/local-devices";
import {
	finishMachinePrewarm,
	prewarmedMachine,
} from "../adapters/machine-prewarm";
import {
	acquireReplacementSlot,
	releaseReplacementSlot,
} from "../adapters/machine-replacement-slots";
import { readWakeFailureStreak } from "../adapters/machine-wake-failures";
import { purgeConversationState } from "../adapters/realtime-delivery";
import { markFreshChatMachine } from "../adapters/setup-catch-up";
import { replaceHelperFork } from "../adapters/subagents";
import {
	setThreadMachineSize,
	threadMachineSize,
} from "../adapters/thread-machine-size";
import { workspaceBootSnapshotId } from "../records/tools-snapshot-store";
import {
	BACKUP_MACHINE_AFTER_MS,
	type BackupMachine,
	wakeOrTakeOver,
	wakeUntilItAnswers,
} from "./backup-machine";
import { cancelServerTurn } from "./cancel-server-turn";
import { startEnvironmentServices } from "./environment-services";
import { WorkspaceProvisionError } from "./errors";
import { detachedFromTurn } from "./machine-call-signal";
import {
	leaveMissingWorkNote,
	type MissingWork,
	missingAfterRestore,
	NOTHING_SAVED,
} from "./missing-work";
import {
	currentSavedWork,
	restoreSessionWorkspace,
} from "./session-checkpoint";
import { baseWorkspaceMachines } from "./session-workspace-machines";
import { ensureWriterWorktree } from "./subagent-worktree";
import { forkWriterWorkspace } from "./subagent-writer";
import { requestTemplateRebuild } from "./template-rebuild";
import { turnSpan } from "./turn-timing";
import type { WorkspaceMachines } from "./workspace-machines";
import type { NewSessionMachinePlacement } from "./workspace-placement";

type ResolveAgentSessionInput = {
	readonly userId: string;
	readonly projectId: string;
	readonly harness: AgentProviderId;
	readonly sessionId?: string;
	readonly createNew?: boolean;
	readonly parentSessionId?: string;
	readonly title?: string;
	readonly listedModelId?: string;
	/** A new chat's machine size; stored on the chat before its machine is made. */
	readonly machineSize?: MachineSizeId;
	readonly task?: {
		readonly prompt: string;
		readonly placement: AgentTaskPlacement;
		readonly access: AgentTaskAccess;
	};
};

type ResolvedAgentSession<Session> = {
	session: Session;
	workspace: {
		id: string;
		providerRef: string | null;
		templateSnapshotId: string | null;
	};
};

/**
 * A chat that already exists is returned without its transcript; a new one
 * (`createNew`) is the row just inserted, transcript included.
 */
async function resolveAgentSessionRecord(
	input: ResolveAgentSessionInput & { readonly createNew: true },
): Promise<ResolvedAgentSession<AgentSessionRecord>>;
async function resolveAgentSessionRecord(
	input: ResolveAgentSessionInput,
): Promise<ResolvedAgentSession<Omit<AgentSessionRecord, "items">>>;
async function resolveAgentSessionRecord(
	input: ResolveAgentSessionInput,
): Promise<ResolvedAgentSession<Omit<AgentSessionRecord, "items">>> {
	// The named chat (and a subagent's parent) is read by id beside the
	// project's environment; the project's whole chat list is read only when
	// it is needed: to pick its latest chat, or the model a new chat inherits.
	// Both are read without their transcripts (megabytes, read at every turn
	// step); only a new chat inheriting its parent's model reads the parent's.
	const [workspace, named, parent] = await Promise.all([
		workspaceForProject(input.userId, input.projectId),
		input.sessionId && !input.createNew
			? agentSessionMetadataForOwner(input.userId, input.sessionId)
			: null,
		input.parentSessionId
			? agentSessionMetadataForOwner(input.userId, input.parentSessionId)
			: null,
	]);
	// A chat never waits for the project's environment (being built, or its
	// build failed): without a template its machine boots fresh
	// (sessionMachinePlan). Only a project with no environment record is
	// refused: the chat row needs it.
	if (!workspace) {
		throw new Error("Prepare a project environment before starting an agent.");
	}
	let listed: Promise<Omit<AgentSessionRecord, "items">[]> | undefined;
	const sessions = () => {
		listed ??= listAgentSessions(input.userId, input.projectId);
		return listed;
	};
	const selected = input.createNew
		? null
		: input.sessionId
			? named
			: input.parentSessionId
				? await childAgentSession(input.userId, input.parentSessionId)
				: ((await sessions())[0] ?? null);
	if (input.sessionId && !input.createNew && !selected) {
		throw new Error("Agent session is not available.");
	}
	if (selected && selected.projectId !== input.projectId) {
		throw new Error("Agent session is not in this project.");
	}
	if (parent && parent.projectId !== input.projectId) {
		throw new Error("The parent task is not in this project.");
	}
	const inherited =
		selected || input.listedModelId?.trim()
			? null
			: await inheritedListedModel(input.userId, input.harness, [
					...(parent ? [parent] : []),
					...(await sessions()),
				]);
	const session =
		selected ??
		(await insertAgentSession({
			userId: input.userId,
			projectId: input.projectId,
			workspaceId: workspace.id,
			harness: input.harness,
			parentSessionId: input.parentSessionId,
			title: input.title,
			listedModelId:
				input.listedModelId?.trim() || inherited?.listedModelId || null,
			task: input.task,
		}));
	// Before the chat's machine is made, so its first start uses the size.
	if (!selected && input.machineSize)
		await setThreadMachineSize(
			input.userId,
			session.id,
			input.machineSize,
		).catch(() => undefined);
	return {
		session,
		workspace: {
			id: workspace.id,
			providerRef: workspace.providerRef,
			templateSnapshotId: workspace.templateSnapshotId,
		},
	};
}

/**
 * The model a new chat takes from its parent and the project's chats
 * (listedModelPreferenceFromSessions). Their transcripts are not read: only
 * what sessionListedModelIsBlocked scans, of the chats on this runtime that
 * name a model.
 */
async function inheritedListedModel(
	userId: string,
	harness: AgentProviderId,
	sessions: readonly Pick<
		AgentSessionRecord,
		"id" | "harness" | "listedModelId"
	>[],
) {
	const scanned = [
		...new Set(
			sessions
				.filter(
					(session) =>
						session.harness === harness && session.listedModelId?.trim(),
				)
				.map((session) => session.id),
		),
	];
	const items = await listedModelBlockItemsForOwner(userId, scanned);
	return listedModelPreferenceFromSessions({
		harness,
		sessions: sessions.map((session) => ({
			harness: session.harness,
			listedModelId: session.listedModelId,
			items: items.get(session.id) ?? [],
		})),
	});
}

/**
 * New chat is a session row. The VM copy waits until Connect or Send so
 * opening a composer does not consume a Freestyle slot.
 */
export async function openAgentSession(input: {
	readonly userId: string;
	readonly projectId: string;
	readonly harness: AgentProviderId;
	readonly parentSessionId?: string;
	readonly title?: string;
	/** Opened to send this message: the chat is claimed for it in the same step. */
	readonly firstMessage?: string;
	readonly machineSize?: MachineSizeId;
	/** Chats a computer holds: their empty server rows are not reopened as a new chat. */
	readonly avoidSessionIds?: readonly string[];
}) {
	const claimTitle =
		input.firstMessage === undefined
			? undefined
			: sessionTitleFromText(input.firstMessage);
	if (!input.parentSessionId && !input.title) {
		const empty = await reusableEmptyChat(
			input.userId,
			input.projectId,
			input.harness,
			claimTitle,
			input.avoidSessionIds,
		);
		if (empty) {
			if (input.machineSize)
				await setThreadMachineSize(
					input.userId,
					empty.id,
					input.machineSize,
				).catch(() => undefined);
			return empty;
		}
	}
	const { session } = await resolveAgentSessionRecord({
		...input,
		title: input.title ?? claimTitle,
		createNew: true,
	});
	return session;
}

/**
 * Creates a subagent's session row under its parent (subagent-tools.ts). The
 * tree's depth, width and budget are admitted by subagentAdmission first.
 */
export async function openAgentTask(input: {
	readonly userId: string;
	readonly projectId: string;
	readonly parentSessionId: string;
	readonly title: string;
	readonly harness: AgentProviderId;
	readonly modelId: string;
	readonly prompt: string;
	readonly placement: AgentTaskPlacement;
	readonly access: AgentTaskAccess;
	/** Lead mode fusion's sidekick: a writer on its parent's machine (src/domain/sidekick.ts). */
	readonly sharedWriter?: boolean;
	/** A writer in its own worktree on its parent's machine (subagent-worktree.ts). */
	readonly worktreeWriter?: boolean;
}) {
	const parent = await agentSessionMetadataForOwner(
		input.userId,
		input.parentSessionId,
	);
	if (!parent || parent.projectId !== input.projectId)
		throw new Error("The parent agent is not available.");
	if (!input.prompt.trim()) throw new Error("A brief is required.");
	if (
		input.placement === "shared" &&
		input.access !== "read_only" &&
		!input.sharedWriter &&
		!input.worktreeWriter
	)
		throw new Error("A subagent on its parent's VM must be read-only.");
	const { session } = await resolveAgentSessionRecord({
		userId: input.userId,
		projectId: input.projectId,
		harness: input.harness,
		parentSessionId: input.parentSessionId,
		title: input.title,
		listedModelId: input.modelId,
		createNew: true,
		task: {
			prompt: input.prompt,
			placement: input.placement,
			access: input.access,
		},
	});
	// A local chat's helper runs on the same computer (docs/local-execution.md).
	await inheritDevicePlacement(input.userId, session.id, input.parentSessionId);
	return session;
}

/** Atomically moves an opened subagent row to working before its first send. */
export async function prepareAgentTaskStart(input: {
	readonly userId: string;
	readonly projectId: string;
	readonly taskSessionId: string;
}) {
	const task = await agentSessionMetadataForOwner(
		input.userId,
		input.taskSessionId,
	);
	if (
		!task ||
		task.projectId !== input.projectId ||
		!task.parentSessionId ||
		!task.taskState
	)
		throw new Error("The subagent is not available.");
	if (task.taskState !== "draft" && task.taskState !== "idle")
		throw new Error("Only a new or idle subagent can be started.");
	await reserveAgentTaskStart(input.userId, input.projectId, task.id);
	const started = await agentSessionMetadataForOwner(input.userId, task.id);
	if (!started) throw new Error("The subagent could not be started.");
	return { task: started };
}

export async function bindAgentSessionMachine(
	machines: WorkspaceMachines,
	input: {
		readonly userId: string;
		readonly projectId: string;
		readonly harness: AgentProviderId;
		readonly sessionId?: string;
		readonly createNew?: boolean;
		readonly parentSessionId?: string;
		readonly title?: string;
		readonly sourceSnapshotId?: string;
		/**
		 * Where a root chat with no machine yet gets one (workspace-placement.ts).
		 * Left out, or answering null, it is copied on Freestyle as before. A
		 * chat that has a machine keeps its provider.
		 */
		readonly placeNewMachine?: NewSessionMachinePlacement;
		/**
		 * Frees machines when Freestyle refuses a fresh chat's create as account
		 * full (an eviction pass, delete only); resolves to how many it deleted.
		 * The refusal does not say whether the running, total-machine or disk cap
		 * answered, so any account-limit refusal runs it; with nothing freed (or
		 * a failure) the chat overflows to EC2 as before. Left out, nothing runs.
		 */
		readonly evictForRoom?: () => Promise<number>;
	},
) {
	// The project's network policy is read beside the machine's binding.
	const policy = machines.applyNetworkPolicy
		? projectNetworkPolicy(input.userId, input.projectId)
		: undefined;
	policy?.catch(() => {});
	const { session, workspace } = await turnSpan("bind:session", () =>
		resolveAgentSessionRecord(input),
	);
	// A fork's VM is still being copied: a VM made here would take its slug.
	if (!session.providerRef && (await conversationForkPending(session.id)))
		throw new Error("This chat's workspace is still being prepared.");
	const selectedSession =
		session.harness === input.harness
			? session
			: await selectAgentSessionHarness(
					input.userId,
					input.projectId,
					session.id,
					input.harness,
				);
	if (selectedSession.providerRef && machines.restoreRetainedSession) {
		const providerRef = selectedSession.providerRef;
		const recovered = await turnSpan("bind:retained", async () =>
			machines.restoreRetainedSession?.(input.userId, session.id, providerRef),
		);
		let running = false;
		if (recovered) {
			try {
				await machines.ensureRunning(WorkspaceId(recovered));
				running = true;
			} catch (cause) {
				// The provider deleted this VM (production 2026-11-27: a 404 here
				// failed a turn in red). Fall through: the plan below replaces
				// it from the snapshot like any other missing VM.
				if (!workspaceLooksGone(failureMessage(cause))) throw cause;
			}
		}
		if (recovered && running) {
			await applyProjectNetworkPolicy(machines, policy, recovered);
			return {
				session: { ...selectedSession, providerRef: recovered },
				providerRef: recovered,
				replaced: false,
				replacedProviderRef: null,
			};
		}
	}
	const machineSize = selectedSession.providerRef
		? undefined
		: ((await threadMachineSize(input.userId, selectedSession.id)) ??
			(await projectMachineSize(input.userId, input.projectId)));
	const placeNewMachine = input.placeNewMachine;
	if (
		placeNewMachine &&
		!selectedSession.providerRef &&
		!selectedSession.parentSessionId &&
		!input.sourceSnapshotId &&
		(await hasFullInternet(policy))
	) {
		// Read before placement: once the chat records its EC2 machine the copy
		// made while the message was typed no longer shows as waiting.
		const prewarmed = await prewarmedMachine(
			input.userId,
			selectedSession.id,
		).catch(() => null);
		const placed = await turnSpan("bind:placement", () =>
			placeNewMachine({
				id: selectedSession.id,
				userId: input.userId,
				projectId: input.projectId,
				machineSize,
			}),
		);
		if (placed) {
			// The chat runs on EC2: the Freestyle copy would never be adopted
			// and nothing else refers to it (the 10-minute sweep skips a chat
			// that has a machine).
			if (prewarmed && machines.destroy)
				await machines.destroy(WorkspaceId(prewarmed)).then(
					() => finishMachinePrewarm(selectedSession.id, { swept: true }),
					() =>
						console.warn(
							"A copied-ahead machine could not be deleted after placement on EC2.",
						),
				);
			return {
				session: {
					...selectedSession,
					providerRef: placed.providerRef,
					machineProvider: "ec2" as const,
				},
				providerRef: placed.providerRef,
				replaced: false,
				replacedProviderRef: null,
			};
		}
	}
	const templateSnapshotId =
		input.sourceSnapshotId ?? workspace.templateSnapshotId;
	// A fresh chat that placement left on Freestyle can still go to EC2 when
	// Freestyle refuses the create at its running cap: the create then gives
	// up at once (no repeats against a full account) and the chat is placed
	// again with Freestyle counted full (caught below).
	const mayOverflowToEc2 = Boolean(
		placeNewMachine && !selectedSession.providerRef,
	);
	const plan: Parameters<typeof executeSessionMachinePlan>[0] = {
		machines: mayOverflowToEc2
			? {
					...machines,
					provisionSession: (slug, snapshotId, size) =>
						machines.provisionSession(slug, snapshotId, size, {
							giveUpAtRunningCap: true,
						}),
				}
			: machines,
		sessionId: session.id,
		sessionProviderRef: session.providerRef,
		restoreMissingWorkspace: checkpointStorageConfigured()
			? async (newId) => {
					const checkpoint = await checkpointForSession(
						input.userId,
						session.id,
					);
					if (
						!checkpoint ||
						!session.providerRef ||
						!isCheckpointOf(checkpoint, session.providerRef)
					)
						throw new Error(
							"No checkpoint exists for the lost workspace; recovery stopped without discarding edits.",
						);
					// The copy is a Freestyle machine, also for a chat that left EC2.
					return missingAfterRestore(
						await restoreSessionWorkspace(
							machines,
							input.userId,
							session.id,
							newId,
							"freestyle",
						),
					);
				}
			: undefined,
		// A root chat's own Freestyle machine: a subagent's shares its parent's.
		...(checkpointStorageConfigured() &&
		session.providerRef &&
		!selectedSession.parentSessionId &&
		(selectedSession.machineProvider ?? "freestyle") === "freestyle"
			? {
					backup: {
						afterMs: BACKUP_MACHINE_AFTER_MS,
						savedWork: () =>
							currentSavedWork(
								machines,
								input.userId,
								session.id,
								session.providerRef as string,
							),
					},
				}
			: {}),
		...(selectedSession.machineProvider === "ec2" && session.providerRef
			? {
					recreateEc2: async () => {
						const deps = liveEc2WorkInProgress();
						if (!deps) return null;
						return recreateLostEc2Workspace(
							{
								id: session.id,
								userId: input.userId,
								projectId: input.projectId,
								providerRef: session.providerRef as string,
								...(machineSize ? { machineSize } : {}),
							},
							deps,
						);
					},
					restoreEc2WorkInProgress: async (newId: string) => {
						const deps = liveEc2WorkInProgress();
						if (!deps) return false;
						return restoreEc2WorkInProgressOnFreestyle(
							{
								id: session.id,
								userId: input.userId,
								projectId: input.projectId,
							},
							{
								writeTextFile: (path, text) =>
									machines.writeTextFile(WorkspaceId(newId), path, text),
								exec: (command, timeoutMs) =>
									machines.exec(WorkspaceId(newId), command, timeoutMs),
							},
							(fullName) =>
								projectCheckoutPath(
									"/home/ubuntu",
									projectFolderName(fullName),
								),
							deps,
						);
					},
					leaveEc2: async () => {
						await moveAgentSessionToFreestyle(
							session.id,
							session.providerRef as string,
						);
					},
				}
			: {}),
		// A root chat whose machine is gone (and has no checkpoint) gets a fresh
		// copy; its committed turns are on its GitHub branch. Codex subscription
		// and API chats both run through api-turn with their transcript in the
		// database, so the harness keeps nothing on the VM worth refusing over.
		replaceMissingReadOnly: !selectedSession.parentSessionId,
		replaceUnstartable: async (vmId, cause) => {
			// Only a failed start of the VM itself counts, never capacity,
			// allowance or auth; and only after it has failed for the whole
			// window, read from the durable record (turns resume on other
			// objects). A failed read never replaces.
			// A spent runtime budget is certain: no wait, replace at once.
			if (machineBudgetSpent(cause)) return true;
			if (!machineStartUnstartable(cause)) return false;
			const streak = await readWakeFailureStreak(vmId);
			// The provider's start queue already waited for this VM: one
			// exhausted ladder is enough, a new VM may land on a freer host.
			const overloaded = machineStartOverloaded(cause);
			return machineStartAbandoned({
				firstFailureAt: streak?.firstAt ?? null,
				failures: streak?.failures,
				now: new Date(),
				...(overloaded
					? {
							windowMs: MACHINE_START_OVERLOAD_ABANDON_WINDOW_MS,
							minFailures: 1,
						}
					: {}),
			});
		},
		workspaceId: workspace.id,
		templateSnapshotId,
		// A fork source is not the project's template: nothing to rebuild for it.
		rebuildMissingTemplate: input.sourceSnapshotId
			? undefined
			: () =>
					requestTemplateRebuild({
						workspaceId: workspace.id,
						sessionId: session.id,
					}).then(() => undefined),
		machineSize,
		templateProviderRef: input.sourceSnapshotId ? null : workspace.providerRef,
		saveTemplateSnapshot: (snapshotId) =>
			saveTemplateSnapshot(workspace.id, snapshotId).then(() => undefined),
		saveSessionProviderRef: (providerRef) =>
			saveAgentSessionProviderRef(session.id, providerRef).then(
				() => undefined,
			),
		swapSessionProviderRef: (from, to) =>
			swapAgentSessionProviderRef(session.id, from, to),
		replacementSlot: {
			acquire: async () => {
				const holder = `${session.id}:${Date.now()}`;
				const slot = await acquireReplacementSlot(holder);
				return slot === null
					? null
					: () => releaseReplacementSlot(slot, holder);
			},
		},
		freshBoot: {
			snapshotId: workspaceBootSnapshotId,
			record: () => markFreshChatMachine(session.id),
		},
	};
	let executed:
		| Awaited<ReturnType<typeof executeSessionMachinePlan>>
		| undefined;
	const runPlan = () =>
		turnSpan("bind:machine", () => executeSessionMachinePlan(plan));
	let refusal: unknown;
	try {
		executed = await runPlan();
	} catch (error) {
		const storageRefusal = freestyleStorageRefusal(error);
		if (
			!mayOverflowToEc2 ||
			!placeNewMachine ||
			!(freestyleRunningCapRefusal(error) || storageRefusal)
		)
			throw error;
		refusal = error;
		// Account full: clear checkpointed old chat machines now and try the
		// create once more before spending an EC2 machine.
		// A full disk is not cleared in time by eviction (it needs a saved checkpoint first): go straight to EC2.
		const freed =
			input.evictForRoom && !storageRefusal
				? await input.evictForRoom().catch(() => 0)
				: 0;
		if (freed > 0) {
			try {
				executed = await runPlan();
			} catch (retry) {
				if (!freestyleRunningCapRefusal(retry)) throw retry;
				refusal = retry;
			}
		}
	}
	if (!executed) {
		const error = refusal;
		if (!placeNewMachine) throw error;
		console.warn("Freestyle is at its running cap; placing the chat on EC2.", {
			session: selectedSession.id,
		});
		const placed = await placeNewMachine({
			id: selectedSession.id,
			userId: input.userId,
			projectId: input.projectId,
			machineSize,
			avoidFreestyle: true,
		}).catch(() => null);
		// EC2 cannot take it either: the refusal surfaces as before (a calm retried queue).
		if (!placed) throw error;
		return {
			session: {
				...selectedSession,
				providerRef: placed.providerRef,
				machineProvider: "ec2" as const,
			},
			providerRef: placed.providerRef,
			replaced: false,
			replacedProviderRef: null,
		};
	}
	await turnSpan("bind:networkPolicy", () =>
		applyProjectNetworkPolicy(machines, policy, executed.providerRef),
	);
	if (executed.missingWork)
		await leaveMissingWorkNote(
			machines,
			executed.providerRef,
			executed.missingWork,
		).catch(() =>
			console.warn("Could not note what a replaced machine is missing."),
		);
	// A fresh copy of the template has none of the project's saved services
	// running: they start in the background, and how each went is added to
	// the environment report the agent reads.
	// Not awaited, so it runs on plain machine calls: a Stop or a failure of
	// the turn that made the copy never leaves the services unstarted.
	// A fresh boot has no saved services yet (fresh-machine-setup.ts).
	if (executed.planKind !== "resume" && executed.planKind !== "boot-fresh")
		void detachedFromTurn(() =>
			startEnvironmentServices(machines, WorkspaceId(executed.providerRef)),
		).catch(() =>
			console.warn("The project's saved services could not be started."),
		);
	return {
		session: {
			...selectedSession,
			providerRef: executed.providerRef,
			...(executed.movedToFreestyle
				? { machineProvider: "freestyle" as const }
				: {}),
		},
		providerRef: executed.providerRef,
		/** True when the chat's VM could not start for too long and a new one replaced it. */
		replaced: executed.planKind === "replace-unstartable",
		/** The VM that was replaced (left running or paused, never destroyed), else null. */
		replacedProviderRef: executed.replacedProviderRef ?? null,
	};
}

/**
 * Every chat machine (writer forks included) gets the project's internet
 * access before its turn runs, so a settings change lands at the next turn.
 */
/** An EC2 workspace has only open internet: a restricted project stays on Freestyle. */
async function hasFullInternet(
	policy: ReturnType<typeof projectNetworkPolicy> | undefined,
) {
	if (!policy) return true;
	return (await policy.catch(() => null))?.mode === "full";
}

async function applyProjectNetworkPolicy(
	machines: WorkspaceMachines,
	policy: ReturnType<typeof projectNetworkPolicy> | undefined,
	providerRef: string,
) {
	if (!machines.applyNetworkPolicy || !policy) return;
	await machines.applyNetworkPolicy(WorkspaceId(providerRef), await policy);
}

/**
 * A reader subagent shares its parent's VM; a writer runs on the fork that
 * subagent-tools saved as its provider ref.
 */
export async function bindPreparedAgentTaskMachine(
	machines: WorkspaceMachines,
	input: {
		readonly userId: string;
		readonly projectId: string;
		readonly task: AgentSessionRecord;
	},
) {
	if (sharesParentMachine(input.task)) {
		if (!input.task.parentSessionId) {
			throw new Error("The reader subagent has no parent machine.");
		}
		const parent = await agentSessionMetadataForOwner(
			input.userId,
			input.task.parentSessionId,
		);
		if (!parent?.providerRef) {
			throw new Error("Start the parent workspace before sharing its state.");
		}
		const recovered = await machines.restoreRetainedSession?.(
			input.userId,
			parent.id,
			parent.providerRef,
		);
		const parentProviderRef = recovered ?? parent.providerRef;
		await machines.ensureRunning(WorkspaceId(parentProviderRef));
		const parentCwd =
			input.task.agentRole === "writer" && input.task.agentFork?.worktree
				? await returnToWorktree(
						baseWorkspaceMachines(machines),
						input.task,
						parent,
						parentProviderRef,
					)
				: undefined;
		const session = await saveAgentSessionProviderRef(
			input.task.id,
			parentProviderRef,
		);
		return {
			session,
			providerRef: parentProviderRef,
			...(parentCwd ? { parentCwd } : {}),
		};
	}
	if (input.task.agentRole === "writer")
		await reforkReleasedWriter(machines, input);
	return bindAgentSessionMachine(machines, {
		userId: input.userId,
		projectId: input.projectId,
		harness: input.task.harness,
		sessionId: input.task.id,
		createNew: false,
	});
}

/**
 * A writer's worktree on its parent's machine, made again when it is gone
 * (removed after its report, or the machine was replaced). Returns the
 * parent's own checkout.
 */
async function returnToWorktree(
	machines: WorkspaceMachines,
	task: AgentSessionRecord,
	parent: Pick<AgentSessionRecord, "agentFork">,
	vmId: string,
) {
	const vm = WorkspaceId(vmId);
	const cwd =
		parent.agentFork?.worktree ??
		(await machines.readTextFile(vm, PROJECT_CWD_PATH))?.trim();
	if (!cwd?.startsWith("/"))
		throw new Error("The parent's repository path is unavailable.");
	const made = await ensureWriterWorktree({
		machines,
		vm,
		cwd,
		record: task.agentFork ?? {},
	});
	if (made)
		await replaceHelperFork(task.id, {
			vmId,
			sourceVmId: vmId,
			bootedAt: new Date().toISOString(),
			...made,
		});
	return cwd;
}

/**
 * A writer whose fork the teardown released (teardownSubagentForks) and that
 * is resumed (agent_send, or a message in its chat) gets a fresh fork of its
 * parent's VM, as a new writer would: its earlier work is in the parent's
 * checkout as the patch and git ref of its report. A release still in
 * progress has its VM deleted first, so the fork's slug is not reused.
 */
async function reforkReleasedWriter(
	machines: WorkspaceMachines,
	input: { readonly userId: string; readonly task: AgentSessionRecord },
) {
	const fork = input.task.agentFork;
	if (!fork?.vmId || (!fork.deletedAt && !fork.releasingAt)) return;
	// A row from before releases cleared it may still name the deleted fork.
	if (input.task.providerRef && input.task.providerRef !== fork.vmId) return;
	if (!input.task.parentSessionId)
		throw new Error("The writer subagent has no parent machine.");
	const parent = await agentSessionMetadataForOwner(
		input.userId,
		input.task.parentSessionId,
	);
	if (!parent?.providerRef)
		throw new Error("Start the parent workspace before resuming its writer.");
	if (!fork.deletedAt) await machines.destroy(WorkspaceId(fork.vmId));
	const parentVm =
		(await machines.restoreRetainedSession?.(
			input.userId,
			parent.id,
			parent.providerRef,
		)) ?? parent.providerRef;
	await machines.ensureRunning(WorkspaceId(parentVm));
	const forked = await forkWriterWorkspace({
		machines,
		parentVm: WorkspaceId(parentVm),
		slug: agentSessionMachineSlug(input.task.id),
	});
	await replaceHelperFork(input.task.id, {
		vmId: forked.vm,
		sourceVmId: parentVm,
		forkMs: forked.forkMs,
		bootedAt: new Date().toISOString(),
		base: forked.base,
		parentHead: forked.parentHead,
	});
}

export async function peekAgentSessionMachine(input: {
	readonly userId: string;
	readonly projectId: string;
	readonly sessionId?: string;
}): Promise<{
	session: Omit<AgentSessionRecord, "items"> | null;
	providerRef: string | null;
}> {
	// A named chat is read by id, else the project's latest; never its
	// history, which can run to megabytes and is not needed here.
	const session = input.sessionId
		? await agentSessionMetadataForOwner(input.userId, input.sessionId)
		: await latestAgentSessionMetadata(input.userId, input.projectId);
	return { session, providerRef: session?.providerRef ?? null };
}

/**
 * Deletes this agent session and its child copies. The project snapshot and
 * template VM stay. A session that was attached to the template before
 * snapshots existed only drops the row.
 */
/**
 * Deletes a chat and its subagent chats: their stored checkpoints, context
 * archives and attachments, their own VMs, then their rows, then the
 * retained-recovery VMs and snapshots only they referenced.
 *
 * Storage and VM failures before the rows go stop the deletion so a retry
 * finds everything again. Retained resources go only once the rows are gone;
 * a failure there is logged and left to provider expiry.
 */
export async function deleteAgentSessionMachine(
	machines: Pick<WorkspaceMachines, "destroy" | "destroySnapshot">,
	input: {
		readonly userId: string;
		readonly projectId: string;
		readonly sessionId: string;
	},
) {
	const session = await agentSessionMetadataForOwner(
		input.userId,
		input.sessionId,
	);
	if (!session || session.projectId !== input.projectId) {
		throw new Error("Agent session is not available.");
	}
	const workspace = await workspaceForProject(input.userId, input.projectId);
	// Ids, machines and roles only: no transcript is read to delete one.
	const children = await descendantAgentSessionMetadata(
		input.userId,
		session.id,
	);
	const removed = [session, ...children];
	// Their running turns stop before their state goes (cancel, then purge).
	for (const chat of removed)
		await cancelServerTurn(input.userId, chat.id, "chat-delete");
	if (checkpointStorageConfigured())
		for (const chat of removed) await removeChatObjects(input.userId, chat.id);
	for (const chat of removed)
		await purgeConversationState(input.userId, chat.id);
	const retained = await chatCleanupTargets(
		input.userId,
		removed.map((chat) => chat.id),
	);
	// Readers run on their parent's VM: never destroy it with them. A VM a
	// session outside this deletion still holds (the parent of a deleted
	// reader, or a legacy shared child's parent) is never destroyed either.
	const held = await providerRefsHeldOutside(
		input.userId,
		removed.map((chat) => chat.id),
	);
	const refs = sessionMachineRefsToDestroy({
		sessionProviderRef: sharesParentMachine(session)
			? null
			: session.providerRef,
		childProviderRefs: children
			.filter((child) => !sharesParentMachine(child))
			.map((child) => child.providerRef),
		templateProviderRef: workspace?.providerRef ?? null,
	}).filter((ref) => !held.has(ref));
	// A machine copied ahead that the chat never adopted (machine-prewarm.ts).
	const prewarmed = session.providerRef
		? null
		: await prewarmedMachine(input.userId, session.id);
	if (prewarmed && !held.has(prewarmed) && !refs.includes(prewarmed))
		refs.push(prewarmed);
	for (const ref of refs) {
		await machines.destroy(WorkspaceId(ref));
	}
	await deleteAgentSessionForOwner(input.userId, session.id);
	const sharedToolsSnapshot = process.env.YTIMESY_TOOLS_SNAPSHOT_ID?.trim();
	const leftovers: string[] = [];
	for (const vmId of retained.vmIds.filter((id) => !refs.includes(id)))
		await machines.destroy(WorkspaceId(vmId)).catch(() => {
			leftovers.push(`vm:${vmId}`);
		});
	for (const snapshotId of retained.snapshotIds.filter(
		(id) => id !== sharedToolsSnapshot,
	))
		await machines.destroySnapshot(AuthSnapshotId(snapshotId)).catch(() => {
			leftovers.push(`snapshot:${snapshotId}`);
		});
	if (leftovers.length)
		console.warn("Chat deletion left provider resources to expire.", {
			sessionId: session.id,
			leftovers,
		});
}

export async function executeSessionMachinePlan(
	input: Parameters<typeof runSessionMachinePlan>[0],
): ReturnType<typeof runSessionMachinePlan> {
	// A project built only on EC2 records an EC2 template ref (and an EC2 build
	// workspace as its provider ref). Neither exists on Freestyle: such a chat
	// starts as a project with no template does, a fresh machine that clones
	// and installs in the background (sessionMachinePlan "boot-fresh").
	if (isEc2TemplateRef(input.templateSnapshotId)) {
		if (!input.sessionProviderRef)
			console.info(
				"The project's template is on EC2 only; this Freestyle chat boots a fresh machine.",
				{ session: input.sessionId },
			);
		return runSessionMachinePlan({
			...input,
			templateSnapshotId: null,
			templateProviderRef: null,
			rebuildMissingTemplate: undefined,
		});
	}
	return runSessionMachinePlan(input);
}

async function runSessionMachinePlan(input: {
	readonly machines: Pick<
		WorkspaceMachines,
		| "snapshotEnvironment"
		| "provisionSession"
		| "ensureRunning"
		| "exec"
		| "writeTextFile"
		| "rebindRetainedSession"
		| "replacementSessionSlug"
	> &
		// Only to drop an unbound copy that lost the race (see the replacement branch).
		Partial<Pick<WorkspaceMachines, "destroy">>;
	readonly sessionId: string;
	readonly sessionProviderRef: string | null;
	readonly replaceMissingReadOnly?: boolean;
	/**
	 * Whether a VM that failed to start (with `cause`) has refused for long
	 * enough that the chat should get a new one. Only asked for a root chat
	 * (replaceMissingReadOnly) resuming its VM. Left out, never replaced.
	 */
	readonly replaceUnstartable?: (
		vmId: string,
		cause: unknown,
	) => Promise<boolean>;
	/** Resolves to what the copy could not hold, if anything. */
	readonly restoreMissingWorkspace?: (
		newId: string,
	) => Promise<MissingWork | undefined>;
	/**
	 * An EC2 chat whose workspace is gone (its spot host was reclaimed) moves
	 * to Freestyle before its replacement is made, so the copy comes from the
	 * project's template (the repository is there) and its checkpoint is
	 * restored onto it; on EC2 it would have been an empty workspace.
	 */
	readonly leaveEc2?: () => Promise<void>;
	/**
	 * Tried first for a lost EC2 workspace: made again under the same id on a
	 * host with room, its saved work-in-progress tree restored (null: no
	 * repository). A throw (no host can take it) falls back to leaveEc2.
	 */
	/** Writes a chat's saved EC2 work-in-progress files onto its Freestyle copy; true when there were any. */
	readonly restoreEc2WorkInProgress?: (newId: string) => Promise<boolean>;
	readonly recreateEc2?: () => Promise<{
		providerRef: string;
		restoredWork: boolean;
	} | null>;
	/** Rebuilds the project's environment (once) when its template is gone; the start then waits and retries. */
	readonly rebuildMissingTemplate?: () => Promise<void>;
	readonly workspaceId: string;
	readonly templateSnapshotId: string | null;
	readonly machineSize?: MachineSizeId;
	readonly templateProviderRef: string | null;
	readonly saveTemplateSnapshot: (snapshotId: string) => Promise<void>;
	readonly saveSessionProviderRef: (providerRef: string) => Promise<void>;
	/** Atomic: true only for the caller that still sees `from` as the chat's machine. */
	readonly swapSessionProviderRef?: (
		from: string,
		to: string,
	) => Promise<boolean>;
	/** A small limit on replacement machines made at once across isolates. */
	readonly replacementSlot?: {
		readonly acquire: () => Promise<(() => Promise<void>) | null>;
	};
	readonly wait?: (ms: number) => Promise<void>;
	/** A fresh machine to take over from one that is slow to wake (backup-machine.ts). */
	readonly backup?: BackupMachine;
	/**
	 * A chat whose project has no template yet: the image it boots from, and
	 * the record that it did (made before the machine is named on the chat,
	 * so a retry finds it). Left out, such a chat is refused as before.
	 */
	readonly freshBoot?: {
		readonly snapshotId: () => Promise<string>;
		readonly record: () => Promise<void>;
	};
}): Promise<{
	providerRef: string;
	planKind:
		| SessionMachinePlan["kind"]
		| "recover-read-only"
		| "recover-checkpoint"
		| "replace-unstartable";
	/** The VM a replace-unstartable copy replaced; never destroyed (it may hold unpushed work). */
	replacedProviderRef?: string;
	/** The lost EC2 workspace was replaced on Freestyle (leaveEc2). */
	movedToFreestyle?: true;
	/** The machine was gone, and the new one lacks this. */
	missingWork?: MissingWork;
}> {
	let snapshotId = input.templateSnapshotId;
	let plan = sessionMachinePlan({
		sessionProviderRef: input.sessionProviderRef,
		templateSnapshotId: snapshotId,
		templateProviderRef: input.templateProviderRef,
	});
	if (plan.kind === "needs-snapshot") {
		await input.machines.ensureRunning(WorkspaceId(plan.providerRef));
		snapshotId = await input.machines.snapshotEnvironment(
			WorkspaceId(plan.providerRef),
			projectEnvironmentSnapshotSlug(input.workspaceId),
			input.machineSize,
		);
		await input.saveTemplateSnapshot(snapshotId);
		plan = sessionMachinePlan({
			sessionProviderRef: input.sessionProviderRef,
			templateSnapshotId: snapshotId,
			templateProviderRef: input.templateProviderRef,
		});
	}
	if (plan.kind === "resume") {
		const old = WorkspaceId(plan.providerRef);
		try {
			if (!input.backup || !snapshotId) await input.machines.ensureRunning(old);
			else {
				const template = snapshotId;
				const backup = await wakeOrTakeOver({
					backup: input.backup,
					wake: () => wakeUntilItAnswers(input.machines, old),
					slot: input.replacementSlot?.acquire,
					copy: async () => {
						const slug = input.machines.replacementSessionSlug
							? await input.machines.replacementSessionSlug(
									input.sessionId,
									old,
								)
							: nextAgentSessionMachineSlug(input.sessionId, null);
						const made = await copyAgentSessionFromTemplate(
							input,
							template,
							slug,
						);
						await resetCopiedSessionScratch(input.machines, made);
						return made;
					},
					drop: async (made) => {
						await input.machines.destroy?.(WorkspaceId(made));
					},
				});
				if (backup) {
					await input.machines.rebindRetainedSession?.(
						input.sessionId,
						plan.providerRef,
						backup,
					);
					if (
						input.swapSessionProviderRef &&
						!(await input.swapSessionProviderRef(plan.providerRef, backup))
					)
						throw new Error(
							"This chat's machine was just replaced by another turn; retrying.",
						);
					if (!input.swapSessionProviderRef)
						await input.saveSessionProviderRef(backup);
					void recordInterruption({
						kind: "machine.start_fallback",
						sessionId: input.sessionId,
						cause: "slow to wake; the saved work moved to a fresh machine",
						recovered: true,
						userVisible: false,
					}).catch(() => undefined);
					return {
						providerRef: backup,
						planKind: "replace-unstartable",
						replacedProviderRef: plan.providerRef,
					};
				}
			}
		} catch (cause) {
			if (
				input.restoreMissingWorkspace &&
				workspaceLooksGone(failureMessage(cause)) &&
				snapshotId
			) {
				const recreated = input.recreateEc2
					? await input.recreateEc2().catch((error: unknown) => {
							console.warn(
								"The lost EC2 workspace could not be made again; moving to Freestyle.",
								{
									session: input.sessionId,
									error: failureMessage(error),
								},
							);
							return null;
						})
					: null;
				if (recreated) {
					await input.saveSessionProviderRef(recreated.providerRef);
					return {
						providerRef: recreated.providerRef,
						...(recreated.restoredWork
							? { planKind: "recover-checkpoint" }
							: {
									planKind: "recover-read-only",
									missingWork: NOTHING_SAVED,
								}),
					};
				}
				if (input.leaveEc2) await input.leaveEc2();
				const moved = input.leaveEc2 ? { movedToFreestyle: true as const } : {};
				const replacement = await copyAgentSessionFromTemplate(
					input,
					snapshotId,
				);
				// Before the copy's first admitted use: retention still names the lost VM.
				await input.machines.rebindRetainedSession?.(
					input.sessionId,
					plan.providerRef,
					replacement,
				);
				await resetCopiedSessionScratch(input.machines, replacement);
				let missing: MissingWork | undefined;
				try {
					missing = await input.restoreMissingWorkspace(replacement);
				} catch (restoreFailure) {
					// No checkpoint: the VM and its unpushed edits are already gone,
					// so refusing helps nobody. A root chat continues on the fresh
					// copy (its committed turns are on its branch).
					if (
						!input.replaceMissingReadOnly ||
						!/No checkpoint exists/.test(failureMessage(restoreFailure))
					)
						throw restoreFailure;
					// A chat that left EC2 has its last turn's work saved on its
					// work-in-progress ref, also when no checkpoint could hold it.
					const restoredWork =
						input.leaveEc2 &&
						(await input.restoreEc2WorkInProgress?.(replacement));
					await input.saveSessionProviderRef(replacement);
					return {
						providerRef: replacement,
						...(restoredWork
							? { planKind: "recover-checkpoint" }
							: {
									planKind: "recover-read-only",
									missingWork: NOTHING_SAVED,
								}),
						...moved,
					};
				}
				// The work-in-progress ref is newer than any checkpoint: it is saved at every turn's end.
				if (
					input.leaveEc2 &&
					(await input.restoreEc2WorkInProgress?.(replacement))
				)
					missing = undefined;
				await input.saveSessionProviderRef(replacement);
				return {
					providerRef: replacement,
					planKind: "recover-checkpoint",
					...(missing ? { missingWork: missing } : {}),
					...moved,
				};
			}
			const gone = workspaceLooksGone(failureMessage(cause));
			if (
				input.replaceMissingReadOnly &&
				snapshotId &&
				!gone &&
				input.replaceUnstartable &&
				(await input.replaceUnstartable(plan.providerRef, cause))
			) {
				// The old VM stays (it may hold unpushed work and expires on its
				// own); the copy gets the next generation's slug so it cannot
				// adopt it. A retry after a crash finds this copy by that slug.
				const slug = input.machines.replacementSessionSlug
					? await input.machines.replacementSessionSlug(
							input.sessionId,
							plan.providerRef,
						)
					: nextAgentSessionMachineSlug(input.sessionId, null);
				const releaseSlot = input.replacementSlot
					? await input.replacementSlot.acquire()
					: async () => undefined;
				// All slots busy: keep waiting on the old VM (the caller's retry),
				// never a burst of creates against an overloaded provider.
				if (!releaseSlot) throw cause;
				// A race, never two owners: the old VM's own start keeps retrying
				// (jittered backoff, Retry-After, capped: ensureRunning's ladder)
				// while the copy is made. Whichever is ready first is the chat's
				// machine; the loser is dropped (the unbound copy is destroyed; the
				// old VM, which may hold unpushed work, never is).
				const copying = copyAgentSessionFromTemplate(
					input,
					snapshotId,
					slug,
				).then(
					(id) => ({ id }),
					(error: unknown) => ({ error }),
				);
				const oldStarted = input.machines
					.ensureRunning(WorkspaceId(plan.providerRef))
					.then(
						() => "old" as const,
						// A failed retry is not a win: wait for the copy.
						() => new Promise<never>(() => undefined),
					);
				const first = await Promise.race([
					oldStarted,
					copying.then(() => "new" as const),
				]);
				if (first === "old") {
					void copying
						.then(async (made) => {
							if ("id" in made)
								await input.machines
									.destroy?.(WorkspaceId(made.id))
									.catch(() => undefined);
						})
						.finally(() => releaseSlot());
					void recordInterruption({
						kind: "machine.start_fallback",
						sessionId: input.sessionId,
						cause: "old VM started first; replacement dropped",
						recovered: true,
						userVisible: false,
					}).catch(() => undefined);
					return { providerRef: plan.providerRef, planKind: "resume" };
				}
				const made = await copying;
				await releaseSlot();
				if ("error" in made) throw made.error;
				const replacement = made.id;
				await input.machines.rebindRetainedSession?.(
					input.sessionId,
					plan.providerRef,
					replacement,
				);
				if (input.swapSessionProviderRef) {
					const swapped = await input.swapSessionProviderRef(
						plan.providerRef,
						replacement,
					);
					if (!swapped)
						// Another turn replaced it first (the same slug, so the same
						// copy, or a newer one): this turn binds again on its retry.
						throw new Error(
							"This chat's machine was just replaced by another turn; retrying.",
						);
				} else await input.saveSessionProviderRef(replacement);
				void recordInterruption({
					kind: "machine.start_fallback",
					sessionId: input.sessionId,
					cause: "replace-unstartable (provider start queue overloaded)",
					recovered: true,
					userVisible: false,
				}).catch(() => undefined);
				await resetCopiedSessionScratch(input.machines, replacement);
				return {
					providerRef: replacement,
					planKind: "replace-unstartable",
					replacedProviderRef: plan.providerRef,
				};
			}
			// A root chat whose VM is gone and whose project has no snapshot yet
			// boots fresh (its committed turns are on its branch) instead of failing.
			if (
				input.replaceMissingReadOnly &&
				gone &&
				!snapshotId &&
				input.freshBoot
			) {
				const booted = await copyAgentSessionFromTemplate(
					input,
					await input.freshBoot.snapshotId(),
				);
				await input.freshBoot.record();
				await input.machines.rebindRetainedSession?.(
					input.sessionId,
					plan.providerRef,
					booted,
				);
				await input.saveSessionProviderRef(booted);
				await resetCopiedSessionScratch(input.machines, booted);
				return {
					providerRef: booted,
					planKind: "recover-read-only",
					missingWork: NOTHING_SAVED,
				};
			}
			if (!input.replaceMissingReadOnly || !gone || !snapshotId) {
				throw cause;
			}
			const replacement = await copyAgentSessionFromTemplate(input, snapshotId);
			await input.machines.rebindRetainedSession?.(
				input.sessionId,
				plan.providerRef,
				replacement,
			);
			await input.saveSessionProviderRef(replacement);
			await resetCopiedSessionScratch(input.machines, replacement);
			return {
				providerRef: replacement,
				planKind: "recover-read-only",
				missingWork: NOTHING_SAVED,
			};
		}
		if (!input.sessionProviderRef)
			await input.saveSessionProviderRef(plan.providerRef);
		return { providerRef: plan.providerRef, planKind: plan.kind };
	}
	if (plan.kind === "boot-fresh") {
		if (!input.freshBoot)
			throw new Error(
				"Prepare a project environment before starting an agent.",
			);
		// Nothing to reseal (there is no template): only capacity lag is retried.
		const booted = await copyAgentSessionFromTemplate(
			input,
			await input.freshBoot.snapshotId(),
		);
		await input.freshBoot.record();
		await input.saveSessionProviderRef(booted);
		return { providerRef: booted, planKind: plan.kind };
	}
	if (plan.kind !== "copy-snapshot") {
		throw new Error("Could not copy the project snapshot.");
	}
	// The project's image can turn out to be gone: the chat then booted plain.
	let bootedPlain = false;
	const { freshBoot } = input;
	const copied = await copyAgentSessionFromTemplate(
		{
			...input,
			...(freshBoot
				? {
						freshBoot: {
							...freshBoot,
							record: async () => {
								bootedPlain = true;
								await freshBoot.record();
							},
						},
					}
				: {}),
		},
		plan.snapshotId,
	);
	// Independent: the chat's row names its copy while the copy's scratch
	// files are cleared (the copy is slug-keyed, so a retry finds it either way).
	await Promise.all([
		input.saveSessionProviderRef(copied),
		resetCopiedSessionScratch(input.machines, copied),
	]);
	return {
		providerRef: copied,
		planKind: bootedPlain ? "boot-fresh" : plan.kind,
	};
}

/** The spending check could not read a snapshot's size (usage-admission.ts), looking through causes. */
function snapshotCannotBeVerified(cause: unknown, depth = 0): boolean {
	if (depth > 4 || !(cause instanceof Error)) return false;
	return (
		/cannot be verified before spending/i.test(
			`${cause.message} ${(cause as { detail?: unknown }).detail ?? ""}`,
		) || snapshotCannotBeVerified(cause.cause, depth + 1)
	);
}

async function copyAgentSessionFromTemplate(
	input: {
		readonly machines: Pick<
			WorkspaceMachines,
			"snapshotEnvironment" | "provisionSession" | "ensureRunning"
		>;
		readonly sessionId: string;
		readonly workspaceId: string;
		readonly templateProviderRef: string | null;
		readonly saveTemplateSnapshot: (snapshotId: string) => Promise<void>;
		readonly templateSnapshotId?: string | null;
		readonly rebuildMissingTemplate?: () => Promise<void>;
		readonly freshBoot?: {
			readonly snapshotId: () => Promise<string>;
			readonly record: () => Promise<void>;
		};
		readonly wait?: (ms: number) => Promise<void>;
		readonly machineSize?: MachineSizeId;
	},
	snapshotId: string,
	machineSlug?: string,
) {
	const slug = machineSlug ?? agentSessionMachineSlug(input.sessionId);
	try {
		return await input.machines.provisionSession(
			slug,
			snapshotId,
			input.machineSize,
		);
	} catch (cause) {
		const message = failureMessage(cause);
		// Only the project's own template can be rebuilt: not a fork source or the fresh-boot image.
		const rebuildable =
			!!input.rebuildMissingTemplate && snapshotId === input.templateSnapshotId;
		// Gone, or there but not startable: its size is read from its build VM.
		const templateLost =
			workspaceLooksGone(message) || snapshotCannotBeVerified(cause);
		if (
			shouldResealProjectSnapshotAfterCopyFailure(message) &&
			input.templateProviderRef
		) {
			let nextSnapshotId: string;
			try {
				await input.machines.ensureRunning(
					WorkspaceId(input.templateProviderRef),
				);
				nextSnapshotId = await input.machines.snapshotEnvironment(
					WorkspaceId(input.templateProviderRef),
					projectEnvironmentSnapshotSlug(input.workspaceId),
					input.machineSize,
				);
			} catch (resealCause) {
				// The VM it was built from is gone, so the snapshot (if it is still
				// there) cannot be started from or sealed again.
				if (rebuildable && workspaceLooksGone(failureMessage(resealCause)))
					return await startPlainWhileRebuilding(input, slug, snapshotId);
				throw resealCause;
			}
			await input.saveTemplateSnapshot(nextSnapshotId);
			return await input.machines.provisionSession(
				slug,
				nextSnapshotId,
				input.machineSize,
			);
		}
		// The snapshot is gone and nothing remains to reseal it from.
		if (rebuildable && templateLost && !input.templateProviderRef)
			return await startPlainWhileRebuilding(input, slug, snapshotId);
		return await retryCopyAfterCapacityLag(input.machines, slug, snapshotId, {
			cause,
			wait: input.wait,
			machineSize: input.machineSize,
		});
	}
}

/**
 * Requests the project's environment rebuild (deduplicated by the caller) and
 * starts the chat now on a plain machine, as for a project whose first build
 * is still running: its turn clones the repository and installs in the
 * background. Never waits for the rebuild, which can fail every time
 * (production 2026-12-29: a chat waited 25 minutes for one, then failed).
 * Without a plain image it fails with the retryable "being rebuilt" error.
 */
async function startPlainWhileRebuilding(
	input: {
		readonly machines: Pick<WorkspaceMachines, "provisionSession">;
		readonly rebuildMissingTemplate?: () => Promise<void>;
		readonly freshBoot?: {
			readonly snapshotId: () => Promise<string>;
			readonly record: () => Promise<void>;
		};
		readonly machineSize?: MachineSizeId;
	},
	slug: string,
	snapshotId: string,
) {
	await input.rebuildMissingTemplate?.().catch(() => undefined);
	if (input.freshBoot) {
		const booted = await input.machines.provisionSession(
			slug,
			await input.freshBoot.snapshotId(),
			input.machineSize,
		);
		await input.freshBoot.record();
		return booted;
	}
	throw new WorkspaceProvisionError({
		operation: "create",
		message: TEMPLATE_REBUILDING_MESSAGE,
		detail: `${TEMPLATE_REBUILDING_DETAIL}: ${snapshotId}`,
	});
}

async function retryCopyAfterCapacityLag(
	machines: Pick<WorkspaceMachines, "provisionSession">,
	slug: string,
	snapshotId: string,
	input: {
		readonly cause: unknown;
		readonly wait?: (ms: number) => Promise<void>;
		readonly machineSize?: MachineSizeId;
	},
) {
	const wait =
		input.wait ??
		((ms: number) =>
			new Promise<void>((resolve) => {
				setTimeout(resolve, ms);
			}));
	let cause = input.cause;
	for (const delay of workspaceCopyCapacityRetryDelaysMs(
		failureMessage(cause),
	)) {
		await wait(delay);
		try {
			return await machines.provisionSession(
				slug,
				snapshotId,
				input.machineSize,
			);
		} catch (retryCause) {
			cause = retryCause;
			if (
				workspaceCopyCapacityRetryDelaysMs(failureMessage(retryCause))
					.length === 0
			) {
				throw retryCause;
			}
		}
	}
	throw cause;
}

/**
 * Guest `rm` of `/tmp` can fail when the snapshot files are root-owned
 * (sticky bit). Freestyle `exec` is not a shell, so reset uses one direct
 * `rm -rf` argv instead of `bash -lc`.
 */
async function resetCopiedSessionScratch(
	machines: Pick<WorkspaceMachines, "exec" | "writeTextFile">,
	copied: WorkspaceId,
) {
	await Promise.all(
		copiedSessionScratchResetCommands().map((command) =>
			machines.exec(copied, command, 15_000),
		),
	);
}
