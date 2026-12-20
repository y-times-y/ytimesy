import { jsonSchema, tool } from "ai";
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import {
	askNextSuggestion,
	type NextSuggestionPrefix,
} from "./next-message-suggestion";

function model(text: string) {
	return new MockLanguageModelV3({
		doStream: async () => ({
			stream: simulateReadableStream({
				chunks: [
					{ type: "stream-start", warnings: [] },
					{ type: "text-start", id: "t" },
					{ type: "text-delta", id: "t", delta: text },
					{ type: "text-end", id: "t" },
					{
						type: "finish",
						finishReason: { unified: "stop", raw: "stop" },
						usage: {
							inputTokens: {
								total: 120,
								noCache: 20,
								cacheRead: 100,
								cacheWrite: 0,
							},
							outputTokens: { total: 6, text: 6, reasoning: 0 },
						},
					},
				],
			}),
		}),
	});
}

const execute = vi.fn(async () => "ran");
const prefix: NextSuggestionPrefix = {
	instructions: "You are a builder.",
	messages: [
		{ role: "user", content: "Fix the bug" },
		{ role: "assistant", content: "Fixed." },
	],
	tools: {
		read: tool({
			description: "Read a file",
			inputSchema: jsonSchema({ type: "object", properties: {} }),
			execute,
		}),
	},
};

describe("askNextSuggestion", () => {
	it("sends the turn's own prefix plus one request, and counts its usage", async () => {
		const mock = model("Add a test for it");
		const result = await askNextSuggestion(
			prefix,
			{ model: mock },
			{ signal: new AbortController().signal, longContextAbove: null },
		);
		expect(result.text).toBe("Add a test for it");
		expect(result.usage).toMatchObject({
			inputTokens: 120,
			outputTokens: 6,
			cacheReadTokens: 100,
			requests: 1,
		});
		expect(mock.doStreamCalls).toHaveLength(1);
		const call = mock.doStreamCalls[0];
		expect(call.prompt[0]).toMatchObject({
			role: "system",
			content: "You are a builder.",
		});
		expect(call.prompt).toHaveLength(4);
		expect(call.prompt.at(-1)?.role).toBe("user");
		// The same definitions (the cached prefix), none of them runnable.
		expect(call.tools?.map((entry) => entry.name)).toEqual(["read"]);
		expect(execute).not.toHaveBeenCalled();
	});
	it("returns no text for a reply that is not a suggestion", async () => {
		const result = await askNextSuggestion(
			prefix,
			{ model: model("...") },
			{ signal: new AbortController().signal, longContextAbove: null },
		);
		expect(result.text).toBeNull();
		expect(result.usage?.outputTokens).toBe(6);
	});
});
