/**
 * The one extra request behind a next message suggestion on an API or plan
 * model: the turn's own instructions, tools and history (so the prompt cache
 * answers for them) plus one short question. The tools keep their definitions
 * but cannot run, and nothing of it is saved to the model's history.
 */
import { type ModelMessage, streamText, type ToolSet } from "ai";
import type { ApiTokenUsage } from "#/domain/api-token-usage";
import { requestTokenUsage } from "#/domain/api-token-usage";
import {
	cleanNextSuggestion,
	NEXT_SUGGESTION_PROMPT,
} from "#/domain/next-suggestion";
import { apiTokenUsage } from "../adapters/api-token-usage";
import type { ModelAgentRuntime } from "./model-agent-loop";

export type NextSuggestionPrefix = {
	readonly instructions: string;
	/** The history as the next request of the turn would have sent it. */
	readonly messages: ModelMessage[];
	readonly tools: ToolSet;
	/** Deferred tools: the ones the turn's last request offered, in order. */
	readonly toolOrder?: readonly string[];
};

export type NextSuggestionReply = {
	readonly text: string | null;
	readonly usage: ApiTokenUsage | null;
};

export async function askNextSuggestion(
	prefix: NextSuggestionPrefix,
	runtime: Pick<
		ModelAgentRuntime,
		"model" | "cacheSettings" | "requestSettings" | "maxOutputTokens"
	>,
	options: {
		readonly signal: AbortSignal;
		readonly longContextAbove: number | null;
	},
): Promise<NextSuggestionReply> {
	const requestSettings =
		runtime.requestSettings ??
		((instructions: string) => ({ system: instructions }));
	const tools = Object.fromEntries(
		Object.entries(prefix.tools).map(([name, entry]) => [
			name,
			{ ...entry, execute: undefined },
		]),
	) as ToolSet;
	const order = prefix.toolOrder ? [...prefix.toolOrder] : undefined;
	const result = streamText({
		...runtime.cacheSettings,
		telemetry: {
			isEnabled: false,
			recordInputs: false,
			recordOutputs: false,
		},
		model: runtime.model,
		messages: [
			...prefix.messages,
			{ role: "user", content: NEXT_SUGGESTION_PROMPT },
		],
		...requestSettings(prefix.instructions),
		tools,
		...(order ? { activeTools: order, toolOrder: order } : {}),
		maxOutputTokens: runtime.maxOutputTokens,
		maxRetries: 0,
		abortSignal: options.signal,
		onError: () => {},
	});
	let text = "";
	for await (const part of result.fullStream) {
		if (part.type === "error") throw part.error;
		if (part.type === "text-delta") text += part.text;
		if (part.type === "abort") throw new Error("Suggestion cancelled.");
	}
	return {
		text: cleanNextSuggestion(text),
		usage: requestTokenUsage(
			apiTokenUsage(await result.totalUsage),
			options.longContextAbove,
		),
	};
}
