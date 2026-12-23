import { type ModelMessage, simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { freshSessionHistory } from "./api-agent-context";
import { type ModelAgentInput, runModelAgent } from "./model-agent-loop";

const usage = {
	inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 },
	outputTokens: { total: 2, text: 2, reasoning: 0 },
};
const answers = () =>
	new MockLanguageModelV4({
		doStream: async () => ({
			stream: simulateReadableStream({
				chunks: [
					{
						type: "finish" as const,
						usage,
						finishReason: { unified: "stop" as const, raw: "stop" },
					},
				],
				initialDelayInMs: null,
				chunkDelayInMs: null,
			}),
		}),
	});

const latest = 'Now add the export button.\n  Keep "this" exactly.';
const requests = ["Never touch config/legacy.json", latest];
const history: ModelMessage[] = [
	{ role: "user", content: requests[0] },
	{ role: "assistant", content: `chose sqlite ${"a".repeat(15_000)}` },
	{ role: "user", content: latest },
	{ role: "assistant", content: `half done ${"b".repeat(15_000)}` },
	{ role: "user", content: "Runtime notice: a command finished" },
];
const isUserRequest = (message: ModelMessage) =>
	message.role === "user" && requests.includes(message.content as string);

const run = async (extra: Partial<ModelAgentInput> = {}) => {
	const model = answers();
	const compact = vi.fn(async () => {
		throw new Error("native compaction must not run");
	});
	const archiveHistory = vi.fn(async (_messages: ModelMessage[]) => ({
		file: "~/.ytimesy/history/part.md",
	}));
	const onStep = vi.fn(async (_messages: ModelMessage[]) => {});
	const snapshot = vi.fn(async () => "M src/app.ts");
	const result = runModelAgent(
		{
			userId: "alice",
			modelId: "gpt-fixture",
			instructions: "Implement",
			messages: history,
			tools: {},
			signal: new AbortController().signal,
			onEvent: async () => {},
			onStep,
			archiveHistory,
			isUserRequest,
			compactionSnapshot: snapshot,
			restoreInstructions: async (messages) => [
				...messages,
				{ role: "user", content: "Project instructions" },
			],
			contextReset: "fresh-session",
			...extra,
		},
		{
			model,
			contextWindow: 16_000,
			workingContextTokens: 4_000,
			backgroundCompaction: true,
			compact,
		},
	);
	return { result, model, compact, archiveHistory, onStep, snapshot };
};

describe("contextReset: fresh-session", () => {
	it("starts a window with one line, the latest request verbatim and project instructions, and nothing else", async () => {
		const { result, model, compact, archiveHistory, snapshot } = await run();
		const messages = await result;
		expect(messages).toHaveLength(3);
		expect(messages[0].role).toBe("user");
		expect(messages[0].content).toContain("~/.ytimesy/history/part.md");
		expect((messages[0].content as string).split("\n")).toHaveLength(1);
		expect(messages[1]).toEqual({ role: "user", content: latest });
		expect(messages[2].content).toBe("Project instructions");
		expect(archiveHistory).toHaveBeenCalledExactlyOnceWith(history);
		expect(compact).not.toHaveBeenCalled();
		expect(snapshot).not.toHaveBeenCalled();
		expect(model.doGenerateCalls).toHaveLength(0);
		expect(model.doStreamCalls).toHaveLength(1);
		const sent = JSON.stringify(model.doStreamCalls[0].prompt);
		expect(sent).not.toContain("legacy.json");
		expect(sent).not.toContain("sqlite");
		expect(sent).not.toContain("half done");
	});

	it("changes nothing below the threshold", async () => {
		const short: ModelMessage[] = [{ role: "user", content: latest }];
		const { result, archiveHistory } = await run({ messages: short });
		expect(await result).toEqual(short);
		expect(archiveHistory).not.toHaveBeenCalled();
	});

	it("keeps the history when it could not be saved", async () => {
		const failed = await run({
			archiveHistory: async () => {
				throw new Error("disk full");
			},
		});
		await expect(failed.result).rejects.toThrow("disk full");
		expect(failed.onStep).not.toHaveBeenCalled();
		expect(failed.model.doStreamCalls).toHaveLength(0);
		const missing = await run({ archiveHistory: undefined });
		await expect(missing.result).rejects.toThrow("saved history");
	});

	it("refuses a request that alone fills the window instead of resetting on every step", async () => {
		const huge = "x".repeat(14_000);
		const { result, model } = await run({
			messages: [{ role: "user", content: huge }],
			isUserRequest: () => true,
		});
		await expect(result).rejects.toThrow("Start a focused follow-up task");
		expect(model.doStreamCalls).toHaveLength(0);
	});

	it("leaves the loop's own compaction in place when unset", async () => {
		const { result, compact } = await run({ contextReset: undefined });
		await expect(result).rejects.toThrow("native compaction must not run");
		expect(compact).toHaveBeenCalledOnce();
	});
});

describe("freshSessionHistory", () => {
	it("names the search tools when the surface has them, and replaces an earlier notice", () => {
		const first = freshSessionHistory(history, "context-1", isUserRequest);
		expect(first[0].content).toContain("search_context_history");
		expect(first[0].content).toContain("read_context_archive");
		expect(first.at(-1)).toEqual({ role: "user", content: latest });
		expect(
			freshSessionHistory(
				[...first, { role: "assistant", content: "more" }],
				"context-2",
				isUserRequest,
			),
		).toEqual(freshSessionHistory(history, "context-2", isUserRequest));
	});
});
