/**
 * Saves what a finished turn's suggestion request answered: the text beside
 * the turn's message (the open chat gets it over its progress stream) and the
 * request's tokens with the turn's own.
 */
import { type ApiTokenUsage, addApiTokenUsage } from "#/domain/api-token-usage";
import type { UserMessageItem } from "#/domain/session-item";
import { type ApiTurn, patchSettledTurnItem } from "./api-turns";
import { addSettledTurnUsage } from "./usage-rollup";

export type NextSuggestionDelivery = {
	/** The turn's message, as the turn settled it. */
	readonly item: UserMessageItem;
	/** Null when the reply was not a suggestion: only its usage is kept. */
	readonly text: string | null;
	readonly usage: ApiTokenUsage | null;
};

export async function deliverNextSuggestion(
	turn: Pick<ApiTurn, "id" | "session_id" | "user_id" | "model_id">,
	input: NextSuggestionDelivery,
) {
	const { item, text, usage } = input;
	if (!text && !usage) return;
	await patchSettledTurnItem(turn, item.id, {
		...(text ? { nextSuggestion: { chatId: turn.session_id, text } } : {}),
		...(usage
			? { apiUsage: addApiTokenUsage(item.apiUsage ?? null, usage) }
			: {}),
	});
	if (usage)
		await addSettledTurnUsage(turn.id, turn.model_id, {
			inputTokens: usage.inputTokens ?? 0,
			outputTokens: usage.outputTokens ?? 0,
			cacheReadTokens: usage.cacheReadTokens ?? 0,
			known: usage.inputTokens !== null && usage.outputTokens !== null,
		});
}
