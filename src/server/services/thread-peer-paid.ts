import { parseModelRouteId } from "#/domain/model-connection";
import { paidModelVerdict } from "#/domain/paid-model";
import type { SessionItem } from "#/domain/session-item";
import { withheldPaidModels } from "#/domain/subagent-model-choice";
import type { ThreadModel } from "#/domain/y-squared-models";
import { askAboutPaidModel } from "./paid-model-ask";

/** What message_thread returns: words for the agent, or the question the person answers first. */
export type PeerSendAnswer = string | ReturnType<typeof askAboutPaidModel>;

export const PEER_BILLING_UNKNOWN =
	"Not sent: whether that thread's model is billed to an API key could not be read. Try again, or ask the person.";

/** The two threads' models, and the thread that would run. */
export type PeerModels = {
	readonly ownModelId: string | null;
	readonly targetModelId: string;
	readonly targetTitle: string;
};

/**
 * "Ask before using a paid key" for a message that starts a turn in another
 * thread: that turn bills the thread's own model. Null: nothing to ask. The
 * person's yes is read from the asking chat's stored items (paid-model.ts), and
 * the model the asking chat runs on itself needs none.
 */
export async function peerPaidAnswer(
	at: PeerModels,
	host: {
		readonly models: () => Promise<{
			readonly models: readonly ThreadModel[];
			/** Absent when it could not be read: the person is asked. */
			readonly askBeforePaid?: boolean;
		}>;
		/** The asking chat's. */
		readonly items: () => Promise<readonly SessionItem[]>;
	},
): Promise<PeerSendAnswer | null> {
	if (at.targetModelId === at.ownModelId) return null;
	const { models, askBeforePaid } = await host.models();
	const model = withheldPaidModels(
		models,
		at.ownModelId ?? "",
		askBeforePaid ?? true,
	).find((one) => one.id === at.targetModelId);
	// An API connection the list does not know (it could not be read, or is gone): never on a guess.
	if (!model && (askBeforePaid ?? true) && parseModelRouteId(at.targetModelId))
		return PEER_BILLING_UNKNOWN;
	if (!model?.asksFirst) return null;
	const verdict = paidModelVerdict({
		model,
		items: await host.items(),
		canAsk: true,
	});
	if (verdict.kind === "allowed") return null;
	return verdict.kind === "ask"
		? askAboutPaidModel(model, at.targetTitle)
		: `Not sent: ${verdict.error}`;
}
