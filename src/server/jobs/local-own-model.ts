import { randomUUID } from "node:crypto";
import type { OutgoingStore } from "#/domain/local-outgoing";
import {
	type LocalProvider,
	localRouteId,
	parseLocalRevision,
} from "#/domain/local-route";
import {
	OWN_MODEL_CONTINUATION_PREFIX,
	type OwnModelChange,
	type OwnModelRequest,
	ownModelContinuationText,
	ownModelLabel,
} from "#/domain/own-model";
import { sessionItemsFromUnknown } from "#/domain/session-item";
import type { ThreadModel } from "#/domain/y-squared-models";
import {
	answerOwnModel,
	type OwnModelAnswer,
	type OwnModelHost,
	type OwnModelState,
} from "../services/own-model";
import type { LocalHelperStorage } from "./local-helpers";
import type { LocalSendRequest } from "./local-send";

/**
 * change_model for the chats this computer keeps itself (docs/local-execution.md):
 * the same rules as the account's (own-model.ts), over the app's own store and
 * queue. The person's yes to a paid model is read from the items stored here.
 */

/** The turn that asks. */
export type LocalOwnModelTurn = {
	readonly session_id: string;
	readonly model_id: string;
	readonly connection_revision: string;
	readonly settings?: unknown;
};

/** What the next turn runs on, until the person sends a message of their own. */
type NextModel = {
	readonly from: string;
	readonly modelId: string;
	readonly reasoning?: string;
	readonly speed?: "fast";
};

export type LocalOwnModelDeps = {
	readonly models: () => readonly ThreadModel[];
	readonly askBeforePaid: () => Promise<boolean>;
	/** A chat's items in the app's store. */
	readonly items: (chatId: string) => readonly unknown[];
	readonly helpers?: LocalHelperStorage;
	readonly queue: Pick<OutgoingStore, "queueList" | "queueUpdate">;
	/** Takes a message behind the running turn; the answer says whether it waits. */
	readonly submit: (request: LocalSendRequest) => Promise<unknown>;
	/** The chat's row in the app shows the new model. */
	readonly noteModel?: (chatId: string, modelId: string) => void;
	/** Drops a waiting message. */
	readonly drop: (chatId: string, messageId: string) => void;
	readonly now?: () => number;
};

export function createLocalOwnModel(deps: LocalOwnModelDeps) {
	const next = new Map<string, NextModel>();

	function runningOn(turn: LocalOwnModelTurn): NextModel | null {
		const provider = parseLocalRevision(turn.connection_revision)?.provider as
			| LocalProvider
			| undefined;
		if (!provider) return null;
		const modelId = localRouteId(provider, turn.model_id);
		const settings = (turn.settings ?? {}) as {
			reasoning?: string;
			speed?: string;
		};
		return {
			from: modelId,
			modelId,
			...(settings.reasoning ? { reasoning: settings.reasoning } : {}),
			...(settings.speed === "fast" ? { speed: "fast" as const } : {}),
		};
	}

	/** Messages waiting on the model the chat left go along; one queued on another was the person's pick. */
	function moveWaiting(chatId: string, left: string, to: NextModel) {
		for (const entry of deps.queue.queueList(chatId)) {
			if (entry.modelId !== left) continue;
			const { variant: _level, speed: _speed, ...rest } = entry;
			deps.queue.queueUpdate({
				...rest,
				modelId: to.modelId,
				...(to.reasoning ? { variant: to.reasoning } : {}),
				...(to.speed ? { speed: to.speed } : {}),
			});
		}
	}

	function hostOf(
		turn: LocalOwnModelTurn,
		/** The chat runs here alone: its next turn can start here whatever its model. */
		startsHere: boolean,
	): OwnModelHost {
		const chatId = turn.session_id;
		const helper = deps.helpers?.get(chatId) ?? null;
		const now = helper ? null : (next.get(chatId) ?? runningOn(turn));
		const itemsOf = (id: string) =>
			sessionItemsFromUnknown([...deps.items(id)]);
		return {
			state: async (): Promise<OwnModelState | null> => {
				if (helper)
					return helper.role === "checker" || !helper.listedModelId
						? null
						: {
								modelId: helper.listedModelId,
								...(helper.budget?.reasoning
									? { reasoning: helper.budget.reasoning }
									: {}),
								helper: true,
							};
				return now
					? {
							modelId: now.modelId,
							...(now.reasoning ? { reasoning: now.reasoning } : {}),
							helper: false,
						}
					: null;
			},
			models: async () => ({
				models: deps.models(),
				askBeforePaid: await deps.askBeforePaid().catch(() => true),
			}),
			items: async (whose) =>
				itemsOf(whose === "person" && helper ? helper.rootId : chatId),
			apply: async (change) => {
				if (helper) {
					// Read again: its turn may have written its record meanwhile.
					const record = deps.helpers?.get(chatId);
					if (!record) return false;
					const { reasoning: _level, ...budget } = record.budget ?? {};
					deps.helpers?.put({
						...record,
						listedModelId: change.modelId,
						budget: record.budget
							? ({
									...budget,
									...(change.reasoning ? { reasoning: change.reasoning } : {}),
								} as typeof record.budget)
							: null,
					});
					return true;
				}
				if (!now) return false;
				const to: NextModel = {
					from: runningOn(turn)?.modelId ?? now.modelId,
					modelId: change.modelId,
					...(change.reasoning ? { reasoning: change.reasoning } : {}),
					...(change.modelId === now.modelId && now.speed
						? { speed: now.speed }
						: {}),
				};
				next.set(chatId, to);
				moveWaiting(chatId, now.modelId, to);
				deps.noteModel?.(chatId, change.modelId);
				return true;
			},
			carryOn: async (change) => {
				if (!startsHere) return false;
				const to = next.get(chatId);
				const answer = (await deps.submit({
					chatId,
					text: ownModelContinuationText(ownModelLabel(change)),
					sentBy: "wake",
					modelId: change.modelId,
					...(to?.reasoning ? { variant: to.reasoning } : {}),
					...(to?.speed ? { speed: to.speed } : {}),
					clientTurnId: randomUUID(),
					messageId: `${OWN_MODEL_CONTINUATION_PREFIX}${randomUUID()}`,
				})) as { readonly queued?: boolean } | null;
				return answer?.queued === true;
			},
		};
	}

	return {
		/** The chat's subscription ran out and its turn went on with another model (local-plan-switch.ts): it stays there. */
		moved(turn: LocalOwnModelTurn, change: OwnModelChange) {
			const chatId = turn.session_id;
			const helper = deps.helpers?.get(chatId);
			if (helper) {
				const { reasoning: _level, ...budget } = helper.budget ?? {};
				deps.helpers?.put({
					...helper,
					listedModelId: change.modelId,
					budget: helper.budget
						? ({
								...budget,
								...(change.reasoning ? { reasoning: change.reasoning } : {}),
							} as typeof helper.budget)
						: null,
				});
				return;
			}
			const from = runningOn(turn);
			if (!from) return;
			const to: NextModel = {
				from: from.modelId,
				modelId: change.modelId,
				...(change.reasoning ? { reasoning: change.reasoning } : {}),
			};
			next.set(chatId, to);
			moveWaiting(chatId, from.modelId, to);
			deps.noteModel?.(chatId, change.modelId);
		},
		answer: (
			turn: LocalOwnModelTurn,
			request: OwnModelRequest,
			startsHere: boolean,
		): Promise<OwnModelAnswer> =>
			answerOwnModel(request, hostOf(turn, startsHere), deps.now),
		/**
		 * A message on its way into a chat: one ytimesy writes itself (a helper's
		 * report, a command's end) names the model of the chat's last turn, so it
		 * follows the agent's change. One the person sends names their choice, and
		 * one that names yet another model is somebody's choice: both end it.
		 */
		applied(request: LocalSendRequest): LocalSendRequest {
			const to = next.get(request.chatId);
			if (!to) return request;
			const namesTheChatsModel =
				request.modelId === to.from || request.modelId === to.modelId;
			if (request.sentBy === "person" || !namesTheChatsModel) {
				next.delete(request.chatId);
				return request;
			}
			const { variant, speed, ...rest } = request;
			const level = variant ?? to.reasoning;
			const pace = to.modelId === request.modelId ? speed : to.speed;
			return {
				...rest,
				modelId: to.modelId,
				...(level ? { variant: level } : {}),
				...(pace ? { speed: pace } : {}),
			};
		},
		/** The person pressed Stop: the turn the agent queued for itself is not wanted any more. */
		stopped(chatId: string) {
			for (const entry of deps.queue.queueList(chatId))
				if (entry.messageId.startsWith(OWN_MODEL_CONTINUATION_PREFIX))
					deps.drop(chatId, entry.messageId);
		},
	};
}

export type LocalOwnModel = ReturnType<typeof createLocalOwnModel>;
