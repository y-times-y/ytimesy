import { movableChatBranch } from "#/domain/chat-branch";
import { WorkspaceId } from "#/domain/ids";
import { safeAttachmentName } from "#/domain/message-attachment";
import { sessionReceivesProjectSecrets } from "#/domain/project-secret";
import { sessionItemsFromUnknown } from "#/domain/session-item";
import { localSubagentModels } from "#/domain/subagent-model-choice";
import type { BoxPortArgs, BoxPortOp } from "#/domain/turn-box-protocol";
import { TurnBoxPortForbidden } from "#/domain/turn-box-protocol";
import { subscriptionRefusalOf } from "#/domain/turn-box-subscription";
import { hasManagedCodexAuth } from "../auth/codex-managed-auth";
import { gitRuntimeOverMachines } from "../services/chat-workspace";
import { ensureConversationCodePoint } from "../services/conversation-recovery";
import { managedGitAuthorForUser } from "../services/managed-git-author";
import { materializeMessageAttachments } from "../services/message-attachments";
import { recordCloudProjectReport } from "../services/project-knowledge";
import {
	loadAgentProjectSecrets,
	loadAgentProjectSecretValues,
	saveAccountWideSecret,
	saveVisibleProjectSecret,
	writeAgentProjectSecrets,
} from "../services/project-secrets";
import { commitSessionTurn } from "../services/turn-commit";
import type { WorkspaceMachines } from "../services/workspace-machines";
import { agentSessionMetadataForOwner } from "./agent-sessions";
import { completedLifecycleContinuations } from "./agent-task-command-receipts";
import {
	releaseHeldAgentTaskEvents,
	saveAgentTaskResultAndEvent,
} from "./agent-task-events";
import { captureServerAnalytics } from "./analytics";
import { type ApiTurn, otherRunningTurnOnMachine } from "./api-turns";
import {
	codexSubscriptionSelection,
	forgetSubscriptionConnection,
} from "./codex-subscription";
import { archiveModelContext } from "./context-archives";
import { conversationPointCodeRef } from "./conversation-recovery";
import { harnessVariantForUser, isDevEvalUser } from "./dev-eval-users";
import {
	abortDeviceChatMove,
	deviceChatMoveState,
	placeChatInCloudFromOwnTurn,
	restoreDeviceChatItems,
} from "./device-move";
import { gitPushRequests } from "./git-push-requests";
import {
	chatPlacement,
	clearDeviceAdoptBranch,
	deviceAdoptBranch,
	localDeviceOffer,
} from "./local-devices";
import { projectImportedSessions } from "./local-imports";
import { loadModelConnection } from "./model-connections";
import {
	DEFAULT_MODEL_FAILOVER_PREFERENCES,
	loadModelFailoverPreferences,
} from "./model-failover-preferences";
import { enabledPluginSkillIndex, pluginSkillBody } from "./plugin-installs";
import {
	readPreparedCheckoutDirectory,
	readProjectDerivedValue,
	readSessionDerivedValue,
	savePreparedCheckoutDirectory,
	saveSessionDerivedValue,
} from "./prepared-checkout";
import { replyRenderersForUser } from "./reply-renderers";
import { acceptPeerInbox, readPeerInbox } from "./server-peer-inbox";
import { subagentAncestors } from "./subagents";
import { prepareTurnAccount, rotateAfterLimit } from "./subscription-accounts";
import { assertCloudConsent } from "./training-consent";
import { readVerificationBaseline } from "./turn-verification";
import { noteUserHub } from "./user-hub-notes";
import { projectYMode } from "./y-mode";
import { noteCrewWaiting } from "./y-squared-crew-client";

/**
 * The edge's handlers for the turn ports a box calls
 * (`POST /box/v1/port`, turn-box-protocol.ts `boxPortArgs`). Each one only
 * composes an existing server function; there is no new SQL here. The user,
 * chat and turn come from the turn row the lease check loaded (so from the
 * grant), never from the arguments; an argument that names another chat or
 * project is refused (TurnBoxPortForbidden). Secrets stay on this side:
 * `modelConnection` drops the sealed credential and `projectSecretNames`
 * returns names and kinds only.
 */
export type TurnBoxPortDeps = {
	/** The edge's account-key machines (Freestyle); read only by the ops that act on the chat's VM. */
	readonly machines?: () => WorkspaceMachines;
	/** The chat's pinned Claude runner (its Durable Object), for Claude Code turns on a box. */
	readonly claudePlacement?: (
		turn: ApiTurn,
		candidate: string,
	) => Promise<string>;
};

export async function turnBoxPort<Op extends BoxPortOp>(
	turn: ApiTurn,
	op: Op,
	args: BoxPortArgs<Op>,
	deps: TurnBoxPortDeps = {},
): Promise<{ served: true; result: unknown } | { served: false }> {
	const result = await handle(turn, { op, args } as PortCall, deps);
	return result === NOT_SERVED ? { served: false } : { served: true, result };
}

type PortCall = {
	[K in BoxPortOp]: { op: K; args: BoxPortArgs<K> };
}[BoxPortOp];

const NOT_SERVED = Symbol("not-served");

/** The turn's chat, read once; a project argument must be this chat's project. */
async function ownMetadata(turn: ApiTurn) {
	const metadata = await agentSessionMetadataForOwner(
		turn.user_id,
		turn.session_id,
	);
	if (!metadata) throw new TurnBoxPortForbidden("session");
	return metadata;
}
async function ownProject(turn: ApiTurn, projectId: string, op: string) {
	const metadata = await ownMetadata(turn);
	if (metadata.projectId !== projectId) throw new TurnBoxPortForbidden(op);
	return metadata;
}

/** The edge's machines and the chat's own VM (from the chat, never from the box). */
async function ownVm(turn: ApiTurn, deps: TurnBoxPortDeps) {
	if (!deps.machines) throw new TurnBoxPortForbidden("no-machines");
	const owner = await ownMetadata(turn);
	if (!owner.providerRef) throw new TurnBoxPortForbidden("no-vm");
	return {
		owner,
		machines: deps.machines(),
		vm: WorkspaceId(owner.providerRef),
	};
}

async function handle(
	turn: ApiTurn,
	call: PortCall,
	deps: TurnBoxPortDeps,
): Promise<unknown> {
	const user = turn.user_id;
	const session = turn.session_id;
	switch (call.op) {
		case "sessionMetadata": {
			if (call.args.sessionId === session) return ownMetadata(turn);
			// The only other chat a turn reads is its parent (a side chat's main).
			const own = await ownMetadata(turn);
			if (own.parentSessionId !== call.args.sessionId)
				throw new TurnBoxPortForbidden(call.op);
			return agentSessionMetadataForOwner(user, call.args.sessionId);
		}
		case "sessionAncestors":
			return subagentAncestors(user, session);
		case "devicePlacement": {
			if (turn.executor !== "device") throw new TurnBoxPortForbidden(call.op);
			const placement = await chatPlacement(user, session);
			if (
				placement?.place !== "device" ||
				placement.deviceId !== turn.device_id
			)
				throw new TurnBoxPortForbidden(call.op);
			// Only the folder. Whether the default-branch push guard is off is the
			// user's own per-folder choice kept in the app on that computer; the
			// project's cloud setting decides nothing there.
			return {
				folder: placement.folder,
				// A chat that came from the cloud: the branch to fetch before its
				// worktree is made (adoptCloudBranch).
				adoptBranch: await deviceAdoptBranch(user, session),
			};
		}
		case "deviceModels": {
			if (turn.executor !== "device" || !turn.device_id)
				throw new TurnBoxPortForbidden(call.op);
			const placement = await chatPlacement(user, session);
			if (
				placement?.place !== "device" ||
				placement.deviceId !== turn.device_id
			)
				throw new TurnBoxPortForbidden(call.op);
			const [device, { askBeforePaid }] = await Promise.all([
				localDeviceOffer(user, turn.device_id),
				loadModelFailoverPreferences(user).catch(
					() => DEFAULT_MODEL_FAILOVER_PREFERENCES,
				),
			]);
			return {
				models: localSubagentModels(device?.capabilities ?? null),
				askBeforePaid,
			};
		}
		case "deviceCommitAuthor": {
			if (turn.executor !== "device") throw new TurnBoxPortForbidden(call.op);
			return { author: await managedGitAuthorForUser(user) };
		}
		case "deviceAdopted": {
			if (turn.executor !== "device") throw new TurnBoxPortForbidden(call.op);
			await clearDeviceAdoptBranch(user, session);
			return {};
		}
		case "deviceRefusedPush": {
			if (turn.executor !== "device") throw new TurnBoxPortForbidden(call.op);
			const owner = await agentSessionMetadataForOwner(user, session);
			if (!owner?.projectId) throw new TurnBoxPortForbidden(call.op);
			await gitPushRequests.recordRefused({
				userId: user,
				projectId: owner.projectId,
				sessionId: session,
				...call.args,
			});
			return gitPushRequests.latestRefused({
				userId: user,
				projectId: owner.projectId,
				owner: call.args.owner,
				name: call.args.name,
				branch: call.args.branch,
			});
		}
		case "deviceMarkPushRequested":
			if (turn.executor !== "device") throw new TurnBoxPortForbidden(call.op);
			return gitPushRequests.markRequested(user, call.args.requestId, session);
		case "deviceProjectSecrets": {
			// Only the computer running this local chat, for its own project;
			// a reader helper gets none (as on a VM).
			if (turn.executor !== "device") throw new TurnBoxPortForbidden(call.op);
			const placement = await chatPlacement(user, session);
			if (
				placement?.place !== "device" ||
				placement.deviceId !== turn.device_id
			)
				throw new TurnBoxPortForbidden(call.op);
			const owner = await agentSessionMetadataForOwner(user, session);
			if (!owner?.projectId || !sessionReceivesProjectSecrets(owner))
				return { secrets: [], names: [] };
			return loadAgentProjectSecretValues(user, owner.projectId);
		}
		case "deviceSaveSecret": {
			if (turn.executor !== "device") throw new TurnBoxPortForbidden(call.op);
			const owner = await agentSessionMetadataForOwner(user, session);
			// A root chat of the user's own project, as the tool is offered.
			if (!owner?.projectId || owner.parentSessionId)
				throw new TurnBoxPortForbidden(call.op);
			const { scope, ...secret } = call.args;
			return scope === "account"
				? saveAccountWideSecret({ userId: user, ...secret })
				: saveVisibleProjectSecret({
						userId: user,
						projectId: owner.projectId,
						...secret,
					});
		}
		case "deviceMoveState":
		case "deviceMoveHistory":
		case "deviceMoveAbort":
		case "deviceMoveCommit": {
			// move_to_cloud: only the computer running this chat, for this chat.
			if (turn.executor !== "device" || !turn.device_id)
				throw new TurnBoxPortForbidden(call.op);
			const placement = await chatPlacement(user, session);
			if (
				placement?.place !== "device" ||
				placement.deviceId !== turn.device_id
			)
				throw new TurnBoxPortForbidden(call.op);
			// The first content of a chat reaching the cloud: the account must
			// have answered the cloud question (the desktop's first-use dialog,
			// Settings > Privacy, or the web). Nothing has been sent yet here.
			if (call.op !== "deviceMoveAbort")
				await assertCloudConsent({
					userId: user,
					desktop: true,
					toCloud: true,
				});
			if (call.op === "deviceMoveState")
				return (
					(await deviceChatMoveState(user, session)) ?? {
						ids: null,
						contentHome: "account",
					}
				);
			if (call.op === "deviceMoveAbort")
				return { restored: await abortDeviceChatMove(user, session) };
			if (call.op === "deviceMoveHistory")
				return {
					written: await restoreDeviceChatItems(
						user,
						session,
						call.args.from,
						sessionItemsFromUnknown(call.args.items),
					),
				};
			if (!movableChatBranch(session, call.args.branch))
				throw new TurnBoxPortForbidden(call.op);
			const owner = await agentSessionMetadataForOwner(user, session);
			if (!owner || owner.parentSessionId)
				throw new TurnBoxPortForbidden(call.op);
			let projectId: string | null = null;
			if (call.args.repository) {
				const { createImportProject } = await import(
					"../services/local-import"
				);
				try {
					projectId = (
						await createImportProject({ userId: user } as never, {
							folder: "/",
							repository: call.args.repository,
						})
					).projectId;
				} catch (error) {
					// The import code throws a Response with the person's message.
					throw new Error(
						error instanceof Response
							? await error.text()
							: "ytimesy could not make a project of that repository.",
					);
				}
			} else if (!owner.projectId)
				throw new Error(
					"This chat has no project: the move needs a repository.",
				);
			const placed = await placeChatInCloudFromOwnTurn({
				userId: user,
				sessionId: session,
				deviceId: turn.device_id,
				branch: call.args.branch,
				projectId,
			});
			if (!placed) throw new TurnBoxPortForbidden(call.op);
			return { placed: true };
		}
		case "importedSessions":
			await ownProject(turn, call.args.projectId, call.op);
			return projectImportedSessions(user, call.args.projectId);
		case "projectYMode":
			await ownProject(turn, call.args.projectId, call.op);
			return projectYMode(user, call.args.projectId);
		case "modelConnection": {
			const connection = await loadModelConnection(user, call.args.id);
			if (!connection) return null;
			const { sealedCredential: _sealed, ...visible } = connection;
			return visible;
		}
		case "codexSelection":
			// A sign-in the provider rejected is the same typed failure the
			// Durable Object's own read would throw: it crosses as a code.
			return codexSubscriptionSelection(user, call.args).then(
				(selection) => ({ selection }),
				(error) => {
					const refused = subscriptionRefusalOf(error);
					if (!refused) throw error;
					return { refusal: { code: refused.code, body: refused.body } };
				},
			);
		case "codexAuth":
			return hasManagedCodexAuth(user);
		case "subscriptionAccount": {
			const result =
				call.args.action === "prepare"
					? await prepareTurnAccount(user, call.args.provider, {
							sessionId: session,
							turnId: turn.id,
						})
					: await rotateAfterLimit(user, call.args.provider, {
							reportedResetAt: call.args.reportedResetAt ?? null,
						});
			// A switched account's login is read afresh, not from the shared read.
			if (
				result &&
				("switched" in result ? result.switched : result.kind === "rotated")
			)
				forgetSubscriptionConnection(user);
			return result;
		}
		case "lifecycleContinuations":
			return completedLifecycleContinuations(session, turn.id);
		case "conversationPointCodeRef":
			return conversationPointCodeRef(user, session, call.args.messageId);
		case "verificationBaseline":
			return readVerificationBaseline(user, session, call.args.directory);
		case "preparedCheckoutDirectory":
			if (call.args.projectId !== null)
				await ownProject(turn, call.args.projectId, call.op);
			return readPreparedCheckoutDirectory(user, session, call.args.projectId);
		case "projectDerivedValue":
			await ownProject(turn, call.args.projectId, call.op);
			return readProjectDerivedValue(user, call.args.projectId, call.args.key);
		case "sessionDerivedValue":
			return readSessionDerivedValue(user, session, call.args.key);
		case "pluginSkillIndex":
			if (call.args.projectId !== null)
				await ownProject(turn, call.args.projectId, call.op);
			return enabledPluginSkillIndex(user, call.args.projectId);
		case "pluginSkillBody":
			return pluginSkillBody(user, call.args.installId, call.args.skill);
		case "replyRenderers":
			return replyRenderersForUser(user);
		case "harnessVariant":
			return harnessVariantForUser(user);
		case "isDevEvalUser":
			return isDevEvalUser(user);
		case "otherRunningTurnOnMachine":
			return otherRunningTurnOnMachine(user, turn.id, call.args.vm);
		case "projectSecretNames": {
			const metadata = await ownMetadata(turn);
			if (!metadata.projectId) return { names: [] };
			const { names } = await loadAgentProjectSecrets(user, metadata.projectId);
			return { names };
		}
		case "savePreparedCheckoutDirectory":
			return savePreparedCheckoutDirectory(user, session, call.args.directory);
		case "saveSessionDerivedValue":
			return saveSessionDerivedValue(
				user,
				session,
				call.args.key,
				call.args.value,
			);
		case "archiveContext":
			return archiveModelContext(user, session, call.args.messages);
		case "cloudProjectReport": {
			const metadata = await ownMetadata(turn);
			return recordCloudProjectReport(
				{ ...metadata, items: call.args.items },
				turn.id,
				call.args.items,
			);
		}
		case "saveTaskResult":
			return saveAgentTaskResultAndEvent({
				sessionId: session,
				summary: call.args.summary,
				turnId: turn.id,
				eventType: call.args.eventType,
			});
		case "releaseHeldTaskEvents":
			return releaseHeldAgentTaskEvents(session);
		case "enqueueTaskEvent":
			return (await import("../jobs/queue")).enqueueAgentTaskEvent(
				call.args.eventId,
			);
		case "analytics":
			await Promise.all(
				call.args.events.map((entry) =>
					captureServerAnalytics(user, entry.event, entry.properties as never, {
						key: entry.identity.key,
						timestamp: new Date(entry.identity.timestamp),
						setOnce: entry.identity.setOnce,
					}),
				),
			);
			return null;
		case "userHubNote":
			return noteUserHub(user, call.args.topics);
		case "crewWaiting":
			await ownProject(turn, call.args.projectId, call.op);
			return noteCrewWaiting({
				sessionId: session,
				userId: user,
				...call.args,
			});
		case "peerInboxRead":
			return readPeerInbox(session);
		case "peerInboxAccept":
			return acceptPeerInbox(session, call.args.ids);
		case "writeSecretsToVm": {
			const { owner, machines, vm } = await ownVm(turn, deps);
			const secrets = await loadAgentProjectSecrets(user, owner.projectId);
			await writeAgentProjectSecrets(machines, vm, secrets);
			return null;
		}
		case "writeAttachmentsToVm": {
			// A name is one path segment, as stored; anything else is not ours.
			for (const attachment of call.args.attachments)
				if (safeAttachmentName(attachment.name) !== attachment.name)
					throw new TurnBoxPortForbidden(call.op);
			const { machines, vm } = await ownVm(turn, deps);
			await materializeMessageAttachments(
				machines,
				vm,
				user,
				session,
				call.args.attachments,
			);
			return null;
		}
		case "commitTurn": {
			// A chat that never got a machine has nothing to commit.
			if (!(await ownMetadata(turn)).providerRef) return null;
			const { owner, machines } = await ownVm(turn, deps);
			const committed = await commitSessionTurn(
				{ ...owner, items: [] },
				call.args.items,
				gitRuntimeOverMachines(machines),
			);
			if (!committed) return null;
			return {
				...(committed.notice ? { notice: committed.notice } : {}),
				publish: Boolean(committed.publish),
			};
		}
		case "ensureCodePoint": {
			const { machines, vm } = await ownVm(turn, deps);
			await ensureConversationCodePoint(user, session, call.args.messageId, {
				machines,
				vm,
				cwd: call.args.cwd,
			});
			return null;
		}
		case "subagent":
			// Loaded on first use: the helper tools pull in the task services.
			return (await import("./turn-box-subagent-port")).subagentPort(
				turn,
				call.args.dep,
				call.args.args,
				{
					...(deps.machines ? { machines: deps.machines } : {}),
				},
			);
		case "memory":
			return (await import("./turn-box-memory-port")).memoryPort(
				turn,
				call.args,
				{ ...(deps.machines ? { machines: deps.machines } : {}) },
			);
		case "planFailover": {
			const { planModelFailover } = await import("../services/model-failover");
			return planModelFailover({
				turn,
				reason: call.args.reason as never,
				evaluation: false,
				child: call.args.child,
				allowCustom: call.args.allowCustom,
			});
		}
		case "peerThread": {
			const { agentSessionMetadataForOwner } = await import("./agent-sessions");
			const self = await agentSessionMetadataForOwner(user, turn.session_id);
			if (!self?.projectId || self.parentSessionId)
				throw new TurnBoxPortForbidden("peerThread:session");
			return (await import("../services/thread-peer-read")).readPeerThread({
				userId: user,
				projectId: self.projectId,
				selfId: self.id,
				...(call.args.id === undefined ? {} : { id: call.args.id }),
			});
		}
		case "wakes":
			// The app answers this one itself (local-chat-wakes.ts); here means it holds no copy of its chats.
			if (turn.executor === "device")
				return "Not created. This computer keeps no copy of its chats, so nothing here could wake this one.";
			return (await import("../services/chat-wakes")).answerWakeCall({
				userId: user,
				sessionId: turn.session_id,
				input: call.args.input,
			});
		case "ownMachine": {
			const { machines } = deps;
			if (!machines) throw new TurnBoxPortForbidden("ownMachine:machines");
			return (await import("../services/own-machine")).answerOwnMachine({
				machines,
				userId: user,
				sessionId: turn.session_id,
				request: call.args.request,
			});
		}
		case "ownModel":
			return (await import("../services/own-model-cloud")).answerCloudOwnModel({
				userId: user,
				sessionId: turn.session_id,
				request: call.args.request,
				running: call.args.running,
				...(turn.executor === "device" && turn.device_id
					? { deviceId: turn.device_id }
					: {}),
			});
		case "peerSend": {
			const { agentSessionMetadataForOwner } = await import("./agent-sessions");
			const self = await agentSessionMetadataForOwner(user, turn.session_id);
			if (!self?.projectId || self.parentSessionId || !deps.machines)
				throw new TurnBoxPortForbidden("peerSend:session");
			return (await import("../services/thread-peer-read")).sendPeerMessage({
				userId: user,
				projectId: self.projectId,
				selfId: self.id,
				id: call.args.id,
				text: call.args.text,
				mode: call.args.mode,
				// An older box sends neither: a new exchange at hop 1.
				exchangeId:
					call.args.exchangeId ?? turn.id.replace(/-/g, "").slice(0, 10),
				hop: call.args.hop ?? 1,
				turnId: turn.id,
				machines: deps.machines(),
				...(turn.executor === "device" && turn.device_id
					? { deviceId: turn.device_id }
					: {}),
			});
		}
		case "ySquared":
			// Loaded on first use: the super agent's tools pull in the send path.
			return (await import("./turn-box-y-squared-port")).ySquaredPort(
				turn,
				call.args.dep,
				call.args.args,
				{ ...(deps.machines ? { machines: deps.machines } : {}) },
			);
		case "helperMemory":
			return (await import("./turn-box-helper-port")).helperMemoryPort(
				turn,
				call.args,
			);
		case "helperStep":
			return (await import("./turn-box-helper-port")).helperStepPort(
				turn,
				call.args,
			);
		case "claude":
			return (await import("./turn-box-claude-port")).claudePort(
				turn,
				call.args,
				deps.claudePlacement ? { placement: deps.claudePlacement } : {},
			);
		case "machineGit":
			return (await import("./turn-box-machine-git-port")).machineGitPort(
				turn,
				call.args,
				{ ...(deps.machines ? { machines: deps.machines } : {}) },
			);
		case "commandReceipt": {
			const receipts = await import("./agent-task-command-receipts");
			const requestId = call.args.requestId ?? "";
			switch (call.args.op) {
				case "claim":
					return receipts.claimAgentTaskCommand(session, requestId);
				case "renew":
					return receipts.renewAgentTaskCommandClaim(session, requestId);
				case "complete": {
					const response = call.args.response as
						| Parameters<typeof receipts.completeAgentTaskCommand>[1]
						| undefined;
					if (typeof response?.id !== "string")
						throw new TurnBoxPortForbidden(call.op);
					return receipts.completeAgentTaskCommand(session, response);
				}
				case "retained": {
					const metadata = await ownMetadata(turn);
					if (!metadata.projectId) return [];
					return [
						...(
							await receipts.retainedTaskCheckResults({
								userId: user,
								projectId: metadata.projectId,
								sessionId: session,
								requestIds: call.args.requestIds ?? [],
							})
						).entries(),
					];
				}
			}
			return null;
		}
		case "canvasRevision":
			return (await import("./canvas-revisions")).savedCanvasRevision(
				session,
				call.args.title,
			);
		case "remoteTool":
			return (await import("./turn-box-tool-port")).remoteToolPort(
				turn,
				{
					tool: call.args.tool,
					input: call.args.input,
					...(call.args.cwd ? { cwd: call.args.cwd } : {}),
				},
				{ ...(deps.machines ? { machines: deps.machines } : {}) },
			);
		case "pushNotices":
			return (
				await import("./git-push-requests")
			).gitPushRequests.claimUnnoticed(user, session);
		case "mcpListing":
			return (await import("./turn-box-mcp-port")).mcpListingPort(turn);
		case "mcpCall":
			return (await import("./turn-box-mcp-port")).mcpCallPort(turn, {
				server: call.args.server,
				tool: call.args.tool,
				input: call.args.input,
			});
		default:
			return NOT_SERVED;
	}
}
