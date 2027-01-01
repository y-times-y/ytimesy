import { APICallError, RetryError, streamText } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { expect, it, vi } from "vitest";
import {
	apiModelFailureMessage,
	SafeApiModelFailure,
} from "#/domain/api-turn-failure";
import {
	failoverNotice,
	failoverQuestion,
	turnFailoverPolicy,
} from "#/domain/model-failover";
import {
	failoverReason,
	retriesSameRoute,
} from "#/domain/model-failover-reason";
import { withRetryNotice } from "./model-retry-notice";

/** xAI's answer to an account whose allowance for the model is zero (2027-01-01). */
const refused = (usage: string) =>
	new APICallError({
		message: "Too Many Requests",
		url: "https://provider.invalid/v1/chat/completions",
		requestBodyValues: {},
		statusCode: 429,
		isRetryable: true,
		responseBody: JSON.stringify({
			code: "resource-exhausted",
			error: `Too many requests for team t and model grok-4.7. Your team's rate limit is — Requests per Minute (actual/limit): ${usage}, Tokens per Minute (actual/limit): ${usage}`,
		}),
	});

const ask = async (usage: string, maxRetries: number) => {
	const doStream = vi.fn(async () => {
		throw refused(usage);
	});
	const said: unknown[] = [];
	let failure: unknown;
	const result = streamText({
		model: withRetryNotice(new MockLanguageModelV4({ doStream }), {
			maxRetries,
			signal: new AbortController().signal,
			onEvent: async (event) => void said.push(event),
		}),
		prompt: "hi",
		maxRetries,
		onError: ({ error }) => {
			failure = error;
		},
	});
	await result.consumeStream();
	return { asked: doStream.mock.calls.length, said, failure };
};

it("asks once when the account's limit for the model is zero, and says so", async () => {
	const { asked, said, failure } = await ask("0/0", 4);
	expect(asked).toBe(1);
	expect(said).toEqual([]);
	expect(failoverReason(failure)).toBe("no-allowance");
	expect(apiModelFailureMessage(failure)).toBe(
		"Your account with this provider doesn't allow requests to this model right now. Pick another model. Your work is saved.",
	);
});

it("still asks again when a real limit was reached", async () => {
	const { asked, said, failure } = await ask("61/60", 1);
	expect(asked).toBe(2);
	expect(said).not.toEqual([]);
	expect(failoverReason(failure)).toBe("rate-limited");
	expect(apiModelFailureMessage(failure)).toContain("Wait a minute");
}, 20_000);

it("reads the zero limit through the retry and safe wrappers", () => {
	const wrapped = new SafeApiModelFailure(
		new RetryError({
			message: "Failed after 5 attempts.",
			reason: "maxRetriesExceeded",
			errors: [refused("0/0")],
		}),
	);
	expect(failoverReason(wrapped)).toBe("no-allowance");
	expect(retriesSameRoute(wrapped, "no-allowance")).toBe(false);
	for (const usage of ["5/0.5", "12/1,000", "0/60"])
		expect(failoverReason(refused(usage)), usage).toBe("rate-limited");
});

it("names the model the account can't use when it switches or asks", () => {
	const from = { model: "Grok 4.7", connection: "Grok plan" };
	const to = { model: "DeepSeek", connection: "DeepSeek key" };
	expect(failoverNotice(from, to, "no-allowance")).toBe(
		"Grok plan doesn't allow requests to Grok 4.7 right now, so this chat continued on DeepSeek via DeepSeek key.",
	);
	expect(failoverQuestion(from, to, "no-allowance")).toMatch(
		/^Grok plan doesn't allow requests to Grok 4\.7 right now\. Continue on DeepSeek/,
	);
	// A subagent's model is gone for the turn, so the closest one takes over.
	expect(
		turnFailoverPolicy({
			enabled: true,
			evaluation: false,
			child: true,
			reason: "no-allowance",
		}),
	).toBe("same-model-first");
});
