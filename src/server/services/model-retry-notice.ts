import { APICallError, type LanguageModel, wrapLanguageModel } from "ai";
import type { ApiAgentEvent } from "#/domain/api-agent-event";
import type { RetryReason } from "#/domain/live-step";
import { noModelAllowance, withoutRetry } from "#/domain/model-allowance";

/**
 * Why a request that failed before any output is asked again; null when it is
 * not, or when neither the connection nor the provider's load is the cause.
 */
export function modelRetryReason(error: unknown): RetryReason | null {
	if (!APICallError.isInstance(error) || !error.isRetryable) return null;
	const { statusCode } = error;
	if (statusCode === undefined) return "connection";
	if (statusCode === 408) return "no-answer";
	return statusCode === 429 || statusCode >= 500 ? "busy" : null;
}

/**
 * The model, saying when the SDK asks it again. The SDK repeats a failed
 * request up to `maxRetries` times with growing waits and tells nobody, so the
 * chat kept "Thinking" through half a minute of a dropped connection.
 */
export function withRetryNotice(
	model: LanguageModel,
	input: {
		readonly maxRetries: number;
		readonly signal: AbortSignal;
		readonly onEvent: (event: ApiAgentEvent) => Promise<void>;
	},
): LanguageModel {
	if (typeof model === "string") return model;
	let failures = 0;
	let shown = false;
	const say = (why: RetryReason | null) =>
		input.onEvent({ type: "retrying", why, ownAgent: true });
	return wrapLanguageModel({
		model,
		middleware: {
			specificationVersion: "v4",
			wrapStream: async ({ doStream }) => {
				try {
					const result = await doStream();
					failures = 0;
					if (shown) {
						shown = false;
						await say(null);
					}
					return result;
				} catch (error) {
					// A limit of zero is the same a minute later: never asked again.
					if (APICallError.isInstance(error) && noModelAllowance(error))
						throw withoutRetry(error);
					failures++;
					const why = modelRetryReason(error);
					// The last failure is the turn's error, not a retry.
					if (why && failures <= input.maxRetries && !input.signal.aborted) {
						shown = true;
						await say(why);
					}
					throw error;
				}
			},
		},
	});
}
