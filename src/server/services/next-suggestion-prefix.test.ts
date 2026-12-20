import { simulateReadableStream, tool } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { expect, it } from "vitest";
import { z } from "zod";
import { NEXT_SUGGESTION_PROMPT } from "#/domain/next-suggestion";
import { runModelAgent } from "./model-agent-loop";
import {
	askNextSuggestion,
	type NextSuggestionPrefix,
} from "./next-message-suggestion";

const usage = (total: number, cacheRead: number) => ({
	inputTokens: { total, noCache: total - cacheRead, cacheRead, cacheWrite: 0 },
	outputTokens: { total: 5, text: 5, reasoning: 0 },
});
type Chunk = Parameters<typeof simulateReadableStream>[0]["chunks"][number];
const stream = (chunks: Chunk[]) => ({
	stream: simulateReadableStream({
		chunks: chunks as never,
		initialDelayInMs: null,
		chunkDelayInMs: null,
	}),
});

// The real loop, then the real suggestion request on the same model: the
// request is the turn's last request, the answer, and one short question.
it("asks on the prefix the finished turn's own last request used, with the tools unrunnable, and counts its usage", async () => {
	let call = 0;
	const ran = { value: 0 };
	const model = new MockLanguageModelV4({
		doStream: async () => {
			call++;
			if (call === 1)
				return stream([
					{
						type: "tool-call",
						toolCallId: "c1",
						toolName: "run",
						input: JSON.stringify({ step: 1 }),
					},
					{
						type: "finish",
						usage: usage(50, 0),
						finishReason: { unified: "tool-calls", raw: "tool_calls" },
					},
				]);
			if (call === 2)
				return stream([
					{ type: "text-start", id: "a" },
					{ type: "text-delta", id: "a", delta: "Done." },
					{ type: "text-end", id: "a" },
					{
						type: "finish",
						usage: usage(80, 50),
						finishReason: { unified: "stop", raw: "stop" },
					},
				]);
			return stream([
				{ type: "text-start", id: "s" },
				{ type: "text-delta", id: "s", delta: "Add a test for it" },
				{ type: "text-end", id: "s" },
				{
					type: "finish",
					usage: usage(90, 80),
					finishReason: { unified: "stop", raw: "stop" },
				},
			]);
		},
	});
	let prefix: NextSuggestionPrefix | null = null;
	await runModelAgent(
		{
			userId: "owner",
			modelId: "gpt-6-astra",
			instructions: "Work",
			messages: [{ role: "user", content: "Fix the bug" }],
			tools: {
				run: tool({
					inputSchema: z.object({ step: z.number() }),
					execute: async () => {
						ran.value++;
						return "ok";
					},
				}),
			},
			signal: new AbortController().signal,
			onEvent: async () => {},
			onSuggestionPrefix: (found) => {
				prefix = found;
			},
		},
		{ model },
	);
	expect(ran.value).toBe(1);
	expect(prefix).not.toBeNull();
	const answer = await askNextSuggestion(
		prefix as unknown as NextSuggestionPrefix,
		{ model },
		{ signal: new AbortController().signal, longContextAbove: null },
	);
	expect(answer.text).toBe("Add a test for it");
	// Metered like any request of the turn.
	expect(answer.usage).toMatchObject({
		inputTokens: 90,
		cacheReadTokens: 80,
		requests: 1,
	});
	expect(model.doStreamCalls).toHaveLength(3);
	const last = model.doStreamCalls[1];
	const extra = model.doStreamCalls[2];
	// The cache prefix: everything the last request sent, in the same order,
	// the same tool definitions, then the model's answer and the question.
	expect(JSON.stringify(extra.prompt.slice(0, last.prompt.length))).toBe(
		JSON.stringify(last.prompt),
	);
	expect(extra.tools?.map((entry) => entry.name)).toEqual(
		last.tools?.map((entry) => entry.name),
	);
	expect(JSON.stringify(extra.prompt.at(-1))).toContain(NEXT_SUGGESTION_PROMPT);
	// Asking never runs a tool.
	expect(ran.value).toBe(1);
});
