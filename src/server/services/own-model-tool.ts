import { type ToolSet, tool } from "ai";
import { z } from "zod";
import { CHANGE_MODEL_TOOL, type OwnModelRequest } from "#/domain/own-model";
import type { OwnModelAnswer } from "./own-model";
import { turnPausingModelOutput } from "./paid-model-ask";

const GAIN =
	"a stronger model or higher reasoning gets further when the work turns out harder than it looked, and a quick one does routine edits sooner and for less";

/**
 * An agent's own model and reasoning (own-model.ts). `answer` goes to where
 * the chat is kept. A helper has no `continue`: its next round is its lead's.
 */
export function changeModelTools(input: {
	readonly helper: boolean;
	readonly answer: (request: OwnModelRequest) => Promise<OwnModelAnswer>;
}): ToolSet {
	const fields = z.object({
		model: z
			.string()
			.trim()
			.min(1)
			.max(300)
			.optional()
			.describe(
				"A model id from agent_models. Omitted: the model stays and only the reasoning changes.",
			),
		reasoning: z
			.string()
			.trim()
			.min(1)
			.max(40)
			.optional()
			.describe("One of the model's levels in agent_models."),
	});
	const description = input.helper
		? `Your own model and reasoning, from your next round: ${GAIN}. This round finishes as it is.`
		: `Your own model and reasoning, from your next turn: ${GAIN}. This turn finishes as it is, because a switch in the middle would lose your reasoning so far and the prompt cache. The chat shows the person one line, and a model they pick afterwards wins. For one billed to their API key the chat asks them first.`;
	return {
		[CHANGE_MODEL_TOOL]: tool({
			description,
			inputSchema: (input.helper
				? fields
				: fields.extend({
						continue: z
							.boolean()
							.optional()
							.describe(
								"End this turn now and carry on in a new one on the new model, so the rest of this request gets it without the person writing again.",
							),
					})) as typeof fields,
			toModelOutput: turnPausingModelOutput,
			execute: async (request: OwnModelRequest) => {
				const answer = await input.answer(request);
				if ("changed" in answer && !answer.changed)
					throw new Error(answer.error);
				return answer;
			},
		}),
	};
}
