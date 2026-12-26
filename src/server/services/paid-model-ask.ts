import type { JSONValue } from "ai";
import { paidModelQuestion } from "#/domain/paid-model";
import type { ThreadModel } from "#/domain/y-squared-models";

/**
 * A result that ends the turn although its tool usually does not
 * (`endsTurn`): the question about a paid model from `agent`, change_model or
 * message_thread,
 * and a model change the agent wants to go on from at once.
 */
export type TurnEndingOutput = { readonly endsTurn: true };

export const endsTurn = (output: unknown): output is TurnEndingOutput =>
	(output as { endsTurn?: unknown } | null | undefined)?.endsTurn === true;

/** Shows the person the question card about this model (api-progress.ts). */
export function askAboutPaidModel(
	model: Pick<ThreadModel, "id" | "label" | "route" | "billing">,
	thread?: string,
) {
	return {
		asked: true as const,
		endsTurn: true as const,
		...paidModelQuestion(model, thread),
	};
}

/** The question's words are the person's to read; the agent needs only to know it was asked. */
export function turnPausingModelOutput({
	output,
}: {
	readonly output: unknown;
}) {
	if (typeof output === "string")
		return { type: "text" as const, value: output };
	const { questions, ...rest } = (output ?? {}) as Record<string, unknown>;
	return {
		type: "json" as const,
		value: (questions && endsTurn(output)
			? {
					...rest,
					next: "Nothing ran yet: the chat now asks the person whether this paid model may be used. Stop here. Their answer arrives as their next message; after a yes, make the same call again.",
				}
			: (output ?? null)) as JSONValue,
	};
}
