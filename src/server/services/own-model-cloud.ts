import { randomUUID } from "node:crypto";
import { SessionItemId } from "#/domain/ids";
import {
	OWN_MODEL_CONTINUATION_PREFIX,
	type OwnModelRequest,
	ownModelContinuationText,
	ownModelLabel,
	ownModelLine,
} from "#/domain/own-model";
import { sessionItemsFromUnknown } from "#/domain/session-item";
import { USER_MESSAGE_BULK_KEYS } from "#/domain/session-item-projection";
import { isSideChat } from "#/domain/side-chat";
import { isActiveSidekick } from "#/domain/sidekick";
import { localSubagentModels } from "#/domain/subagent-model-choice";
import {
	type AgentSessionRecord,
	agentSessionItemsOfKindsForOwner,
	agentSessionMetadataForOwner,
} from "../adapters/agent-sessions";
import { localDeviceOffer } from "../adapters/local-devices";
import { loadModelFailoverPreferences } from "../adapters/model-failover-preferences";
import { queueUserMessageWhileRunning } from "../adapters/queued-user-messages";
import { subagentAncestors } from "../adapters/subagents";
import {
	setHelperModel,
	setThreadModel,
	threadModelSettings,
} from "../adapters/thread-model";
import {
	answerOwnModel,
	type OwnModelAnswer,
	type OwnModelHost,
} from "./own-model";
import { ySquaredThreadModels } from "./y-squared-models";

/** The settings the asking turn runs with: what a change of the level alone keeps. */
export type RunningTurnSettings = {
	readonly reasoning?: string;
	readonly speed?: "fast" | "ultrafast";
	readonly alternateContext?: boolean;
};

type Chat = Omit<AgentSessionRecord, "items">;

/** A person's chats and their helpers: not a side chat or a role the harness runs (setThreadModel refuses a Super agent's row). */
function changesItsOwnModel(chat: Chat) {
	if (isSideChat(chat)) return false;
	return chat.parentSessionId
		? chat.agentRole !== "checker" &&
				!chat.agentBudget?.checkerPair &&
				!isActiveSidekick(chat)
		: !chat.agentRole;
}

/** change_model for a chat the account keeps: cloud chats, and a computer's chats without a store of their own. */
export async function answerCloudOwnModel(input: {
	readonly userId: string;
	readonly sessionId: string;
	readonly request: OwnModelRequest;
	readonly running: RunningTurnSettings;
	/** The computer this turn runs on: only its models count then. */
	readonly deviceId?: string;
}): Promise<OwnModelAnswer> {
	const { userId, sessionId, running } = input;
	const chat = await agentSessionMetadataForOwner(userId, sessionId);
	if (!chat?.listedModelId || !changesItsOwnModel(chat))
		return answerOwnModel(input.request, noOwnModel);
	const modelId = chat.listedModelId;
	const helper = !!chat.parentSessionId;
	// A change made earlier in this same turn is what the next one builds on.
	const pending = helper
		? null
		: await threadModelSettings(userId, sessionId, modelId);
	const reasoning = helper
		? (chat.agentBudget?.reasoning ?? running.reasoning)
		: pending
			? pending.variant
			: running.reasoning;
	const kept = pending
		? {
				speed: pending.speed ?? (pending.fast ? ("fast" as const) : undefined),
				alternateContext: pending.alternateContext,
			}
		: { speed: running.speed, alternateContext: running.alternateContext };
	const itemsOf = (id: string) => chatApprovalItems(userId, id);
	const settingsFor = (target: string, level: string | undefined) => ({
		...(level ? { variant: level } : {}),
		...(target === modelId && kept.speed ? { speed: kept.speed } : {}),
		...(target === modelId && kept.alternateContext
			? { alternateContext: true }
			: {}),
	});
	const host: OwnModelHost = {
		state: async () => ({
			modelId,
			...(reasoning ? { reasoning } : {}),
			helper,
		}),
		models: () => chatModels(userId, chat.projectId, input.deviceId),
		items: async (whose) => {
			if (whose === "own" || !helper) return itemsOf(sessionId);
			const root = (await subagentAncestors(userId, sessionId)).at(-1);
			if (!root) throw new Error("This helper's chat could not be found.");
			return itemsOf(root.id);
		},
		apply: async (change, model) => {
			if (helper)
				return setHelperModel({
					userId,
					helperId: sessionId,
					fromModelId: modelId,
					modelId: change.modelId,
					harness: model.harness,
					...(change.reasoning ? { reasoning: change.reasoning } : {}),
				});
			const { found } = await setThreadModel({
				userId,
				projectId: chat.projectId,
				sessionId,
				modelId: change.modelId,
				harness: model.harness,
				...settingsFor(change.modelId, change.reasoning),
				line: ownModelLine(change),
				changeId: randomUUID(),
				movesOnly: modelId,
			});
			return found;
		},
		carryOn: async (change, model) => {
			const text = ownModelContinuationText(ownModelLabel(change));
			const { speed, ...settings } = settingsFor(
				change.modelId,
				change.reasoning,
			);
			const outcome = await queueUserMessageWhileRunning(userId, sessionId, {
				item: {
					kind: "userMessage",
					id: SessionItemId(`${OWN_MODEL_CONTINUATION_PREFIX}${randomUUID()}`),
					text,
					sentBy: "wake",
				},
				message: text,
				harnessId: model.harness,
				modelId: change.modelId,
				...settings,
				...(speed
					? model.harness === "codex"
						? { fast: true }
						: { speed }
					: {}),
				released: false,
			});
			return outcome === "queued";
		},
	};
	return answerOwnModel(input.request, host);
}

const noOwnModel: OwnModelHost = {
	state: async () => null,
	models: async () => ({ models: [] }),
	items: async () => [],
	apply: async () => false,
	carryOn: async () => false,
};

/** The items the person's yes to a paid model is read from (paid-model.ts). */
export async function chatApprovalItems(userId: string, id: string) {
	return sessionItemsFromUnknown(
		(
			await agentSessionItemsOfKindsForOwner(
				userId,
				[id],
				["userQuestion", "userMessage", "notice"],
				{ omit: USER_MESSAGE_BULK_KEYS },
			)
		).get(id) ?? [],
	);
}

/** What the chats of a project may run on, and whether a paid key is asked about; on a computer, that computer's. */
export async function chatModels(
	userId: string,
	projectId: string,
	deviceId: string | undefined,
) {
	if (!deviceId) return ySquaredThreadModels(userId, projectId);
	const [device, preferences] = await Promise.all([
		localDeviceOffer(userId, deviceId),
		loadModelFailoverPreferences(userId).catch(() => null),
	]);
	return {
		models: localSubagentModels(device?.capabilities ?? null),
		...(preferences ? { askBeforePaid: preferences.askBeforePaid } : {}),
	};
}
