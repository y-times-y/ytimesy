import { Effect } from "effect";
import type { AgentProviderId } from "#/domain/agent-provider";
import {
	type IncomingAttachment,
	type MessageAttachment,
	withAttachmentNote,
} from "#/domain/message-attachment";
import {
	sessionItemsFromUnknown,
	sessionItemsQueuedWithUser,
} from "#/domain/session-item";
import { USER_MESSAGE_BULK_KEYS } from "#/domain/session-item-projection";
import {
	SIDE_CHAT_PARENT_ITEM_KINDS,
	sideChatBudget,
	sideChatModelRefusal,
	sideChatModelText,
	sideChatSendTarget,
} from "#/domain/side-chat";
import {
	type AgentSessionRecord,
	agentSessionItemsOfKindsForOwner,
	agentSessionMetadataForOwner,
	deleteAgentSessionForOwner,
	insertAgentSession,
	saveAgentTaskState,
	sideChatForParent,
} from "../adapters/agent-sessions";
import {
	assertLocalPlaceAllowed,
	chatPlacement,
	followParentPlacement,
} from "../adapters/local-devices";
import { queueUserMessageWhileRunning } from "../adapters/queued-user-messages";
import { saveSubagentSpec } from "../adapters/subagents";
import {
	type HarnessSessionScope,
	sendHarnessWorkspaceTask,
} from "./harness-workspace-session";
import { storeMessageAttachments } from "./message-attachments";
import { publicSessionView, withQueuedMessages } from "./queued-user-messages";
import type { WorkspaceMachines } from "./workspace-machines";

export type SideChatSend = {
	readonly userId: string;
	readonly projectId: string;
	readonly parentSessionId: string;
	readonly harnessId: AgentProviderId;
	readonly modelId: string;
	readonly text: string;
	readonly idempotencyKey: string;
	readonly attachments?: readonly IncomingAttachment[];
	readonly variant?: string;
	readonly speed?: "standard" | "fast" | "ultrafast";
	readonly alternateContext?: boolean;
};

/**
 * Starts or continues the chat's side conversation. The parent row is only
 * read, for the snapshot the side model sees. A running parent turn is not
 * queued, stopped, or steered.
 */
export async function sendSideChatMessage(
	machines: WorkspaceMachines,
	input: SideChatSend,
) {
	const parent = await agentSessionMetadataForOwner(
		input.userId,
		input.parentSessionId,
	);
	if (!parent || parent.projectId !== input.projectId || parent.parentSessionId)
		throw new Error("Open a chat before starting a side chat.");
	// A side chat runs where Main does (docs/local-execution.md): on Main's
	// computer with that computer's models, or in the cloud with cloud models.
	// Refused before anything is created, so a local chat's context never
	// reaches a cloud model.
	const place = (await chatPlacement(input.userId, parent.id)) ?? {
		place: "cloud" as const,
	};
	const refusal = sideChatModelRefusal({
		parent:
			place.place === "device"
				? { place: "device", deviceId: place.deviceId }
				: { place: "cloud" },
		modelId: input.modelId,
	});
	if (refusal) throw new Error(refusal);
	if (place.place === "device") {
		if (!place.deviceId || !place.folder)
			throw new Error(
				"The computer this chat ran on was removed. Move the chat to the cloud to continue.",
			);
		await assertLocalPlaceAllowed(
			input.userId,
			{ deviceId: place.deviceId, folder: place.folder },
			input.modelId,
		);
	}
	// Only the item kinds the snapshot shows, not the whole transcript.
	const parentItems =
		(
			await agentSessionItemsOfKindsForOwner(
				input.userId,
				[parent.id],
				SIDE_CHAT_PARENT_ITEM_KINDS,
				// parentContextLine reads each item's text, command, status and paths: no tool input or output.
				{ omit: [...USER_MESSAGE_BULK_KEYS, "apiUsage", "input", "output"] },
			)
		).get(parent.id) ?? [];
	const side = await ensureSideChat(parent, input.harnessId, input.modelId);
	// Its place follows Main's, whether it was just made or Main moved since.
	await followParentPlacement(input.userId, side.id, parent.id);
	const target = sideChatSendTarget({
		parentSessionId: parent.id,
		sideSessionId: side.id,
		sideTurnStatus: side.turnStatus,
	});
	const scope: HarnessSessionScope = {
		userId: input.userId,
		projectId: input.projectId,
		sessionId: target.sessionId,
		harnessId: input.harnessId,
		createNew: false,
	};
	const snapshot = sessionItemsFromUnknown(parentItems);
	const modelText = sideChatModelText(input.text, snapshot);
	let stored: readonly MessageAttachment[] | undefined;
	if (target.queueOn === "side") {
		// Files go to private storage once, whether the message waits or starts now.
		stored = input.attachments?.length
			? await storeMessageAttachments(input.userId, side.id, input.attachments)
			: undefined;
		const queued = await queueSideTurn(
			input,
			side.id,
			sideChatModelText(withAttachmentNote(input.text, stored), snapshot),
			stored,
		);
		if (queued === "full")
			throw new Error(
				"This side chat already has too many messages waiting. Wait for some to be delivered before sending another.",
			);
		if (queued === "queued")
			return { sideSessionId: side.id, view: await publicSessionView(scope) };
	}
	const sent = await Effect.runPromise(
		sendHarnessWorkspaceTask(machines, scope, {
			text: input.text,
			modelId: input.modelId,
			runtimeText: modelText,
			idempotencyKey: input.idempotencyKey,
			...(stored?.length
				? { storedAttachments: stored }
				: input.attachments?.length
					? { attachments: input.attachments }
					: {}),
			...(input.variant ? { variant: input.variant } : {}),
			...(input.speed ? { speed: input.speed } : {}),
			...(input.alternateContext !== undefined
				? { alternateContext: input.alternateContext }
				: {}),
		}),
	);
	return { sideSessionId: side.id, view: await withQueuedMessages(sent) };
}

/** The side column's transcript. Nothing is created until the user sends. */
export async function readSideChat(input: {
	readonly userId: string;
	readonly projectId: string;
	readonly parentSessionId: string;
	readonly harnessId: AgentProviderId;
}) {
	const parent = await agentSessionMetadataForOwner(
		input.userId,
		input.parentSessionId,
	);
	if (!parent || parent.projectId !== input.projectId || parent.parentSessionId)
		return { sessionId: null, view: null };
	const side = await sideChatForParent(input.userId, parent.id);
	if (!side) return { sessionId: null, view: null };
	return {
		sessionId: side.id,
		view: await publicSessionView({
			userId: input.userId,
			projectId: input.projectId,
			sessionId: side.id,
			harnessId: side.harness,
			createNew: false,
		}),
	};
}

async function ensureSideChat(
	parent: Omit<AgentSessionRecord, "items">,
	harnessId: AgentProviderId,
	modelId: string,
) {
	const existing = await sideChatForParent(parent.userId, parent.id);
	if (existing) return existing;
	const created = await insertAgentSession({
		userId: parent.userId,
		projectId: parent.projectId,
		workspaceId: parent.workspaceId,
		harness: harnessId,
		parentSessionId: parent.id,
		title: "Side chat",
		listedModelId: modelId,
		task: {
			prompt: "Side conversation with the user about this chat.",
			placement: "shared",
			access: "read_write",
		},
	});
	try {
		await saveSubagentSpec(parent.userId, created.id, {
			role: "writer",
			budget: sideChatBudget(),
		});
		await saveAgentTaskState(created.id, "idle");
	} catch (cause) {
		await deleteAgentSessionForOwner(parent.userId, created.id).catch(() => {});
		throw cause;
	}
	return {
		...created,
		agentRole: "writer" as const,
		agentBudget: sideChatBudget(),
		taskState: "idle" as const,
		turnStatus: "idle" as const,
	};
}

async function queueSideTurn(
	input: SideChatSend,
	sideSessionId: string,
	modelText: string,
	attachments?: readonly MessageAttachment[],
) {
	const item = sessionItemsQueuedWithUser(
		[],
		input.text,
		input.idempotencyKey,
		false,
		attachments ? [...attachments] : undefined,
	).at(-1);
	if (item?.kind !== "userMessage")
		throw new Error("Side chat message is empty.");
	return queueUserMessageWhileRunning(input.userId, sideSessionId, {
		item,
		message: modelText,
		harnessId: input.harnessId,
		modelId: input.modelId,
		...(input.variant ? { variant: input.variant } : {}),
		...(input.speed ? { speed: input.speed } : {}),
		...(input.alternateContext !== undefined
			? { alternateContext: input.alternateContext }
			: {}),
	});
}
